"""Command-line orchestration; parsing and inference stay in their modules."""
import argparse
import json
import sqlite3
import sys

from app.agent.session import AgentSession, SendingNotConfirmed
from app.agent.prompt_loader import load_prompt
from app.indexer import index_repository, status_summary
from app.repository import Repository, database_path, validate_database
from app.storage import Storage


def main(argv=None):
    parser = argparse.ArgumentParser(description="Analyze committed Python, Vue 3 and Spring projects")
    parser.add_argument("command", choices=["index", "status", "overview", "explain", "analyze", "chat"])
    parser.add_argument("repository")
    parser.add_argument("question", nargs="?")
    parser.add_argument("--database", help="SQLite file outside the target repository")
    parser.add_argument("--accept-sending", action="store_true",
                        help="確認此專案可透過你的 ChatGPT 帳號向 Codex 送出程式碼片段、搜尋命中與 Git 歷史")
    args = parser.parse_args(argv)
    if args.command in {"explain", "analyze"} and not (args.question or "").strip():
        parser.error("explain 與 analyze 需要提供問題")
    if args.command in {"index", "status", "chat"} and args.question:
        parser.error("此指令不接受 question 參數")
    session = None
    try:
        repo = Repository(args.repository)
        database = args.database or database_path(repo.root)
        validate_database(repo.root, database)
        with Storage(database) as store:
            if args.accept_sending:
                store.confirm_sending(str(repo.root))
            confirmed = store.sending_confirmed(str(repo.root))
        if args.command == "index":
            indexed = index_repository(repo.root, database)
            if confirmed:
                session = AgentSession(repo.root, database, include_send_usage=True)
                understanding = session.ask("overview", load_prompt('index-cli'), revision=indexed["commit"])
                output = {**understanding["coverage"], "parsed_files": indexed["parsed_files"], "understanding": understanding}
            else:
                output = indexed
                print("已完成本機索引。請加上 --accept-sending 確認送出告知後才會產生概述。", file=sys.stderr)
        elif args.command == "status":
            with Storage(database) as store:
                snapshot = store.snapshot(str(repo.root))
            if snapshot is None:
                raise ValueError("尚未建立索引，請先執行 index")
            output = status_summary(snapshot) | {"needs_update": snapshot["commit"] != repo.head()}
        else:
            if not confirmed:
                raise SendingNotConfirmed()
            session = AgentSession(repo.root, database, include_send_usage=True)
            if args.command == "chat":
                with Storage(database) as store:
                    if store.snapshot(str(repo.root)) is None:
                        raise ValueError("尚未建立索引；請先執行 index")
                print("輸入問題開始對話；輸入 /exit 結束。", file=sys.stderr)
                while True:
                    try:
                        question = input().strip()
                    except EOFError:
                        break
                    if question == "/exit":
                        break
                    if question:
                        print(json.dumps(session.ask("chat", question), ensure_ascii=False), flush=True)
                return 0
            output = session.ask(args.command, args.question or load_prompt('overview-cli'))
        print(json.dumps(output, ensure_ascii=False, indent=2))
        return 0
    except (ValueError, OSError, RuntimeError, sqlite3.Error) as error:
        print(str(error), file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("已中止；已保存的索引仍保留。", file=sys.stderr)
        return 130
    finally:
        if session:
            session.close()


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    raise SystemExit(main())
