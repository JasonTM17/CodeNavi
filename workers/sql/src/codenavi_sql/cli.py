from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import re
import subprocess

from .certification.integration import run_catalog, run_native
from .contracts.errors import JudgeError
from .execution.executor import execute_job
from .execution.slots import SlotConfig, preflight, reap_expired
from .transport.pull_worker import run_pull_worker
from .transport.server import serve


def _source_tree_state() -> tuple[str, str]:
    try:
        head = subprocess.run(["git", "rev-parse", "HEAD"], text=True, capture_output=True, check=True).stdout.strip()
        status = subprocess.run(
            ["git", "status", "--porcelain=v1", "--untracked-files=all"],
            text=True,
            capture_output=True,
            check=True,
        ).stdout
    except (OSError, subprocess.CalledProcessError):
        raise JudgeError("SOURCE_TREE_UNVERIFIED") from None
    return head, status


def _verified_source_state(source_commit: str) -> tuple[str, str]:
    head, status = _source_tree_state()
    if head != source_commit:
        raise JudgeError("SOURCE_COMMIT_MISMATCH")
    if status:
        raise JudgeError("SOURCE_TREE_DIRTY")
    return head, status


def main() -> None:
    parser=argparse.ArgumentParser(description="CodeNavi internal native SQL worker")
    sub=parser.add_subparsers(dest="command",required=True)
    server=sub.add_parser("serve")
    server.add_argument("--host",default="127.0.0.1")
    server.add_argument("--port",type=int,default=8110)
    server.add_argument("--slots",type=int,default=2)
    sub.add_parser("health")
    sub.add_parser("janitor")
    run=sub.add_parser("execute")
    run.add_argument("job",type=Path,help="Trusted private internal job, never browser input")
    integration=sub.add_parser("integration")
    integration.add_argument("--dialect",choices=["postgresql","mysql"],required=True)
    integration.add_argument("--catalog",type=Path)
    integration.add_argument("--report",type=Path)
    integration.add_argument("--source-commit")
    integration.add_argument("--evidence-ref")
    pull=sub.add_parser("pull-worker",help="Pull-mode daemon: heartbeat, claim, fetch input, execute, report")
    pull.add_argument("--spring-url",default=os.environ.get("CODENAVI_SPRING_URL",""))
    pull.add_argument("--worker-id",default=os.environ.get("CODENAVI_WORKER_ID","sql-worker"))
    pull.add_argument("--capability",default=os.environ.get("CODENAVI_SQL_CAPABILITY","sql_query:postgresql"))
    pull.add_argument("--slots",type=int,default=int(os.environ.get("CODENAVI_SQL_SLOTS","2")))
    pull.add_argument("--poll-seconds",type=float)
    pull.add_argument("--max-iterations",type=int)
    args=parser.parse_args()
    try:
        if args.command=="pull-worker":
            if not re.fullmatch(r"sql_query:(postgresql|mysql)", args.capability):
                raise JudgeError("INVALID_CAPABILITY")
            code, output = run_pull_worker(
                args.spring_url,
                args.worker_id,
                args.capability,
                args.slots,
                os.environ.get("CODENAVI_WORKER_TOKEN",""),
                args.poll_seconds,
                max_iterations=args.max_iterations,
            )
            print(json.dumps(output,ensure_ascii=False,indent=2))
            sys.exit(code)
        config=SlotConfig.from_env()
        if args.command=="serve":
            serve(args.host,args.port,config,os.environ.get("CODENAVI_SQL_TOKEN",""),args.slots)
            return
        if args.command=="health":
            output={d:preflight(config,d) for d in ("postgresql","mysql")}
            code=0 if all(c["available"] for c in output.values()) else 2
        elif args.command=="janitor":
            output=reap_expired(config);code=0 if not output["quarantined"] else 2
        elif args.command=="execute":
            output=execute_job(json.loads(args.job.read_text()),config);code=0 if output["verdict"]!="SE" else 2
        else:
            source_commit=args.source_commit or os.environ.get("GITHUB_SHA") or os.environ.get("CODENAVI_SOURCE_COMMIT")
            if not source_commit:
                try:
                    source_commit=subprocess.run(["git","rev-parse","HEAD"],text=True,capture_output=True,check=True).stdout.strip()
                except (OSError,subprocess.CalledProcessError):
                    raise JudgeError("SOURCE_COMMIT_REQUIRED") from None
            if not re.fullmatch(r"[a-f0-9]{40}",source_commit):
                raise JudgeError("INVALID_SOURCE_COMMIT")
            _verified_source_state(source_commit)
            output=run_catalog(config,args.dialect,args.catalog) if args.catalog else run_native(config,args.dialect)
            after_head, after_status = _source_tree_state()
            if after_head != source_commit or after_status:
                raise JudgeError("SOURCE_TREE_CHANGED")
            evidence_ref=args.evidence_ref or (str(args.report) if args.report else "stdout")
            capability=preflight(config,args.dialect)
            if not capability["available"]:
                raise JudgeError(capability["reasonCode"])
            output.update(contractVersion=1,gate="sql-content-native" if args.catalog else "sql-native",passed=True,sourceCommit=source_commit,sourceTreeVerified=True,
                          dialects={args.dialect:{"passed":True,"cancellationSafe":not bool(args.catalog),"imageId":capability.get("imageId"),"runtimeDigest":config.images[args.dialect].split("@")[-1],"evidenceRef":evidence_ref}})
            if args.report:
                args.report.parent.mkdir(parents=True,exist_ok=True)
                args.report.write_text(json.dumps(output,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
            code=0
        print(json.dumps(output,ensure_ascii=False,indent=2))
        sys.exit(code)
    except JudgeError as error:
        print(json.dumps({"status":"blocked" if error.code in {"DOCKER_UNAVAILABLE","ENGINE_DIGEST_REQUIRED","LINUX_RESOURCE_ISOLATION_REQUIRED","SECCOMP_REQUIRED"} else "fail","reasonCode":error.code}))
        sys.exit(2)
    except AssertionError as error:
        print(json.dumps({"status":"fail","reason":str(error)}))
        sys.exit(1)


if __name__=="__main__":main()
