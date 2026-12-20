"""CLI arguments and JSON views over the shared project catalog and agent session."""
import argparse
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys

from app.agent.disclosure import sent_items
from app.agent.session import AgentSession, SendingNotConfirmed
from app.agent.telemetry import Timings
from app.repository import Repository, database_path, validate_database
from app.settings import prepare_data_dir
from app.storage import Storage
from app.workspace.catalog import ProjectCatalog
from app.workspace.project import WebProject


def _arguments(argv):
    parser = argparse.ArgumentParser(description="RepoLore 分析 Git 專案已提交的版本")
    parser.add_argument("command", choices=["index", "map", "ask", "chat", "status"])
    parser.add_argument("repository")
    parser.add_argument("question", nargs="?")
    parser.add_argument("--database", type=Path, help="SQLite file outside the target repository")
    parser.add_argument("--accept-sending", action="store_true",
                        help="確認此專案可透過你的 ChatGPT 帳號向 Codex 送出程式碼片段、搜尋命中與 Git 歷史")
    parser.add_argument("--rebuild", action="store_true", help="重新建立完整功能地圖（限 map）")
    args = parser.parse_intermixed_args(argv)
    if args.command == "ask":
        if not (args.question or "").strip():
            parser.error("ask 需要提供問題")
    elif args.question is not None:
        parser.error("此指令不接受 question 參數")
    if args.rebuild and args.command != "map":
        parser.error("--rebuild 只適用於 map")
    return args


def _map_output(project, sent):
    nodes = {node["id"]: node for node in project["nodes"]}
    features = {}
    for node in project["nodes"]:
        if node["type"] != "Feature":
            continue
        feature = {key: node[key] for key in ("name", "description", "entry", "implementation_changed") if key in node}
        feature["evidence"] = [{key: span[key] for key in ("path", "start", "end")} for span in node["evidence"]]
        feature["implements"] = []
        features[node["id"]] = feature
    for edge in project["edges"]:
        if edge["type"] == "IMPLEMENTS":
            symbol = nodes[edge["source"]]
            label = project["layers"][symbol["path"]]
            features[edge["target"]]["implements"].append({
                "qualified": symbol["qualified"], "location": f"{symbol['path']}:{symbol['line']}",
                "layer": project["symbol_layers"].get(symbol["id"], label["layer"]), "side": label["side"]})
    return {"commit": project["commit"], "map": project["map"], "summary": project["overview"]["summary"],
            "features": list(features.values()), "unread": project["overview"]["unread"], "sent": sent}


def _ask(project, question):
    project.catalog.refresh(project.project(), project.session.timings)
    return project.ask({"question": question})["answer"]


def _chat(project):
    print("輸入問題開始對話；輸入 /exit 結束。", file=sys.stderr)
    while True:
        try:
            question = input().strip()
        except EOFError:
            return
        if question == "/exit":
            return
        if question:
            print(json.dumps(_ask(project, question), ensure_ascii=False), flush=True)


def _execute(args):
    repo = Repository(args.repository)
    database = args.database
    if database is None:
        directory, warning = prepare_data_dir()
        if warning:
            print(warning, file=sys.stderr)
        database = database_path(repo.root, directory)
    validate_database(repo.root, database)
    with Storage(database) as store:
        if args.accept_sending:
            store.confirm_sending(str(repo.root))
        if args.command in {"map", "ask", "chat"} and not store.sending_confirmed(str(repo.root)):
            raise SendingNotConfirmed()

    if args.command in {"ask", "chat"}:
        # A CLI invocation does not own the worker's pending messages.
        with closing(WebProject(repo.root, database, interrupt_pending=False)) as project:
            if args.command == "ask":
                return _ask(project, args.question)
            return _chat(project)

    catalog = ProjectCatalog(repo, database)
    if args.command == "status":
        current = catalog.state()
        if current["coverage"] is None:
            raise ValueError("尚未建立索引，請先執行 index")
        return {**current["coverage"], "needs_update": current["needs_index"], "map": current["map"]}

    def new_session():
        return closing(AgentSession(repo.root, database))

    catalog.reconcile()
    if args.command in {"index", "map"}:
        current = catalog.refresh(catalog.state(), Timings(database))
        if args.command == "index":
            return {**current["coverage"], "parsed_files": catalog.last_parsed_files, "map": current["map"]}
        updated = catalog.build_map(current, new_session, rebuild=args.rebuild)
        # Reusing the published map must not replay the previous build's receipts.
        sent = sent_items([]) if updated is current else updated["overview"]["sent"]
        return _map_output(updated, sent)


def main(argv=None):
    args = _arguments(argv)
    try:
        output = _execute(args)
        if output is not None:
            print(json.dumps(output, ensure_ascii=False, indent=2))
        return 0
    except (ValueError, OSError, RuntimeError, sqlite3.Error) as error:
        print(str(error), file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("已中止；已保存的索引仍保留。", file=sys.stderr)
        return 130


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    raise SystemExit(main())
