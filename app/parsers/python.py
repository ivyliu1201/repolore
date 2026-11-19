"""Python AST extraction; target code is never executed."""
import ast
from app.graph import node


def parse_python(path, text):
    tree = ast.parse(text, filename=path)
    result = {"nodes": [], "imports": [], "calls": [], "edges": [], "language": "Python", "errors": []}
    package = path.rsplit("/", 1)[0].replace("/", ".") if "/" in path else ""

    class Visitor(ast.NodeVisitor):
        def __init__(self):
            self.scope = []
            self.definition_scope = None
            self.current = None
            self.shadowed = {n.id for statement in tree.body
                             if not isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))
                             for n in ast.walk(statement) if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store)}

        def visit_Import(self, item):
            for alias in item.names:
                result["imports"].append({"module": alias.name, "name": "", "alias": alias.asname or alias.name,
                                          "line": item.lineno, "scope": ".".join(self.scope)})

        def visit_ImportFrom(self, item):
            module = item.module or ""
            if item.level:
                prefix = package.split(".") if package else []
                prefix = prefix[:len(prefix) - item.level + 1]
                module = ".".join(filter(None, [*prefix, module]))
            for alias in item.names:
                result["imports"].append({"module": module, "name": alias.name,
                                          "alias": alias.asname or alias.name, "line": item.lineno,
                                          "scope": ".".join(self.scope)})

        def definition(self, item, kind):
            qualified = ".".join([*self.scope, item.name])
            declaration = ("class_declaration" if isinstance(item, ast.ClassDef) else
                           "method_definition" if isinstance(self.definition_scope, ast.ClassDef) else
                           "function_definition")
            entity = node(path, kind, item.name, item.lineno, item.end_lineno,
                          qualified=qualified, declaration=declaration)
            result["nodes"].append(entity)
            previous = self.current, self.shadowed, self.definition_scope
            self.current = entity["id"]
            self.definition_scope = item
            self.shadowed = set(previous[1])
            arguments = getattr(item, "args", None)
            if arguments:
                self.shadowed.update(a.arg for a in [*arguments.posonlyargs, *arguments.args, *arguments.kwonlyargs,
                                                     *([arguments.vararg] if arguments.vararg else []),
                                                     *([arguments.kwarg] if arguments.kwarg else [])])
            # Rebinding makes a simple name insufficient to prove its imported target.
            self.shadowed.update(n.id for n in ast.walk(item) if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store))
            self.scope.append(item.name)
            self.generic_visit(item)
            self.scope.pop()
            self.current, self.shadowed, self.definition_scope = previous

        def visit_FunctionDef(self, item):
            self.definition(item, "Test" if item.name.startswith("test_") else "Symbol")

        visit_AsyncFunctionDef = visit_FunctionDef

        def visit_ClassDef(self, item):
            kind = "DataModel" if any(isinstance(d, ast.Name) and d.id == "dataclass" for d in item.decorator_list) else "Symbol"
            self.definition(item, kind)

        def visit_Call(self, item):
            if self.current and isinstance(item.func, (ast.Name, ast.Attribute)):
                name = ast.unparse(item.func)
                result["calls"].append({"source": self.current, "name": name, "line": item.lineno,
                                         "shadowed": name.split(".")[0] in self.shadowed,
                                         "scope": ".".join(self.scope)})
            self.generic_visit(item)

    Visitor().visit(tree)
    return result
