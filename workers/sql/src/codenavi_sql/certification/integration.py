"""Explicit native-engine gates. Missing capability fails; no green skips."""
from __future__ import annotations

import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys
import secrets
import threading
import time

from ..contracts.payload import SqlSpec, dataset_digest
from ..contracts.errors import JudgeError
from ..execution.executor import execute_job
from ..contracts.protocol import CONTRACT_VERSION
from ..execution.slots import Slot, SlotConfig, preflight


def identity() -> dict:
    return {"recordId":secrets.token_hex(12),"domainId":"integration","attemptId":secrets.token_urlsafe(24),"generation":1,"leaseToken":secrets.token_urlsafe(32),"sequence":0}


def job(spec: dict, source: str, datasets: list[dict], purpose: str = "submit") -> dict:
    return {"contractVersion":CONTRACT_VERSION,"identity":identity(),"purpose":purpose,"source":source,"spec":spec,"datasets":datasets,"testPackageDigest":dataset_digest(datasets)}


def manifest_job(manifest: dict, dialect: str, source: str, purpose: str = "validate") -> dict:
    datasets=[{"id":t["id"],"visibility":"hidden" if t["hidden"] else "public","schema":t["input"][dialect]["schema"],"seed":t["input"][dialect]["seed"],"expected":t["expected"][dialect]} for t in manifest["testcases"] if purpose!="run" or not t["hidden"]]
    return job(manifest["sql"]["dialects"][dialect],source,datasets,purpose)


def run_native(config: SlotConfig, dialect: str) -> dict:
    capability=preflight(config,dialect)
    if not capability["available"]:
        raise JudgeError(capability["reasonCode"])
    columns=[{"name":"value","type":"integer","nullable":True}]
    spec={"dialect":dialect,"tables":["numbers"],"columns":columns,"comparison":{"mode":"bag"},"limits":{}}
    dataset={"id":"native-private","visibility":"hidden","schema":["CREATE TABLE numbers (value BIGINT)"],"seed":["INSERT INTO numbers (value) VALUES (1),(1),(2),(NULL),(9007199254740993)"],"expected":{"columns":columns,"rows":[[{"type":"integer","value":v}] for v in ("1","1","2")]+[[{"type":"null"}],[{"type":"integer","value":"9007199254740993"}]]}}
    checks=[]
    def check(name, source, expected_verdict, selected_spec=spec, selected_dataset=dataset):
        result=execute_job(job(selected_spec,source,[selected_dataset]),config)
        if result["verdict"]!=expected_verdict:
            raise AssertionError(f'{name}: expected {expected_verdict}, received {result["verdict"]}/{result["reasonCode"]}')
        if "publicFeedback" in result:
            raise AssertionError("hidden output leaked")
        checks.append({"gate":name,"status":"pass","verdict":result["verdict"],"runtime":result.get("runtime"),"timingMs":result["timingMs"]})
        return result
    check("native reference, null, duplicate, bigint", "SELECT value FROM numbers", "AC")
    check("duplicate multiplicity", "SELECT DISTINCT value FROM numbers", "WA")
    check("native bigint off by one", "SELECT CASE WHEN value > 9007199254740992 THEN value+1 ELSE value END AS value FROM numbers", "WA")
    empty={**dataset,"seed":[],"expected":{"columns":columns,"rows":[]}}
    check("empty metadata matches", "SELECT value FROM numbers", "AC",selected_dataset=empty)
    check("empty metadata mismatch", "SELECT value,value FROM numbers", "WA",selected_dataset=empty)
    limited={**spec,"limits":{"max_rows":2,"preview_rows":1}}
    # Oracle must fit while candidate creates too many rows.
    two={**dataset,"seed":["INSERT INTO numbers (value) VALUES (1),(2)"],"expected":{"columns":columns,"rows":[[{"type":"integer","value":"1"}],[{"type":"integer","value":"2"}]]}}
    check("output limit physically terminates stream", "SELECT a.value FROM numbers a CROSS JOIN numbers b", "OLE",limited,two)
    long_data={**dataset,"seed":["INSERT INTO numbers(value) VALUES "+",".join(f"({i})" for i in range(60))],"expected":{"columns":columns,"rows":[[{"type":"integer","value":str(i)}] for i in range(60)]}}
    check("wrong row beyond preview", "SELECT CASE WHEN value=51 THEN 999 ELSE value END AS value FROM numbers", "WA", selected_dataset=long_data)
    decimal_columns=[{"name":"value","type":"decimal","nullable":True}]
    decimal_spec={**spec,"columns":decimal_columns}
    decimal_data={"id":"decimal","visibility":"hidden","schema":["CREATE TABLE numbers(value DECIMAL(20,6))"],"seed":["INSERT INTO numbers(value) VALUES(1.234567)"],"expected":{"columns":decimal_columns,"rows":[[{"type":"decimal","value":"1.234567"}]]}}
    check("native exact decimal", "SELECT value FROM numbers", "AC", decimal_spec, decimal_data)
    check("decimal rounding is wrong", "SELECT CAST(value AS DECIMAL(20,2)) AS value FROM numbers", "WA", decimal_spec, decimal_data)
    # Direct adapter tests intentionally bypass parser to check the second layer.
    from importlib import import_module
    driver=import_module("codenavi_sql.execution.drivers."+dialect)
    parsed=SqlSpec.parse(spec)
    with Slot(config,dialect,secrets.token_hex(16)) as slot:
        runtime=driver.provision(slot,parsed,dataset,threading.Event())
        measured_isolation=slot.isolation_evidence()
        try:
            driver.execute(slot,parsed,"SELECT 1; SELECT 2",threading.Event())
        except JudgeError as error:
            if error.verdict!="RE":raise
        else:raise AssertionError("driver accepted multiple statements")
        forbidden="SELECT rolpassword FROM pg_authid" if dialect=="postgresql" else "SELECT authentication_string FROM mysql.user"
        try:
            driver.execute(slot,parsed,forbidden,threading.Event())
        except JudgeError as error:
            if error.code!="SQL_PERMISSION_DENIED":raise
        else:raise AssertionError("candidate accessed privileged catalog")
        # Bypass both parser and SELECT-only driver cursor: the role itself
        # must reject writes even without a read-only transaction setting.
        connection=driver._connect(slot,"codenavi_candidate",slot.candidate_password)
        try:
            with connection.cursor() as cursor:
                try:
                    cursor.execute("DELETE FROM numbers")
                except Exception as error:
                    state=getattr(error,"sqlstate",None)
                    number=error.args[0] if error.args else None
                    if state not in {"42501", "25006"} and number not in {1142, 1143, 1227, 1290, 1792}:
                        raise AssertionError("write failed for a reason other than missing privilege") from error
                else:
                    raise AssertionError("candidate role mutated fixture")
        finally:
            connection.close()
        checks.append({"gate":"native protocol and privilege defense","status":"pass","runtime":runtime})
    # Expensive COUNT avoids reliance on forbidden sleep/system functions.
    heavy={**dataset,"seed":["INSERT INTO numbers(value) VALUES "+",".join(f"({i})" for i in range(100))]}
    busy="SELECT COUNT(*) AS value FROM numbers a CROSS JOIN numbers b CROSS JOIN numbers c CROSS JOIN numbers d WHERE a.value + b.value >= 0 AND (SELECT COUNT(*) FROM numbers e WHERE e.value <= d.value) >= 0"
    for cancel_test in (False,True):
        signal=threading.Event()
        with Slot(config,dialect,secrets.token_hex(16)) as slot:
            driver.provision(slot,parsed,heavy,signal)
            timer=threading.Timer(.2,signal.set) if cancel_test else None
            if timer:timer.start()
            try:
                driver.execute(slot,parsed,busy,signal)
            except JudgeError as error:
                target="CANCELED" if cancel_test else "SQL_QUERY_TIMEOUT"
                if error.code!=target:raise AssertionError(f"watchdog expected {target}, received {error.code}") from error
            else:raise AssertionError("unbounded busy query completed unexpectedly")
            finally:
                if timer:timer.cancel()
        checks.append({"gate":"native cancel + destruction" if cancel_test else "native watchdog + destruction","status":"pass"})
    check("clean subsequent attempt after timeout/cancel", "SELECT value FROM numbers", "AC")
    from contextlib import ExitStack
    with ExitStack() as stack:
        left=stack.enter_context(Slot(config,dialect,secrets.token_hex(16)))
        right=stack.enter_context(Slot(config,dialect,secrets.token_hex(16)))
        one={**dataset,"seed":["INSERT INTO numbers(value) VALUES (1)"]}
        two={**dataset,"seed":["INSERT INTO numbers(value) VALUES (2)"]}
        driver.provision(left,parsed,one,threading.Event())
        driver.provision(right,parsed,two,threading.Event())
        a=driver.execute(left,parsed,"SELECT value FROM numbers",threading.Event())
        b=driver.execute(right,parsed,"SELECT value FROM numbers",threading.Event())
        if a.rows!=((('integer',1),),) or b.rows!=((('integer',2),),):
            raise AssertionError("concurrent slots shared state")
    checks.append({"gate":"two concurrent slots preserve separate state","status":"pass"})
    from ..execution.slots import reap_expired
    orphan=Slot(config,dialect,secrets.token_hex(16))
    orphan.__enter__()
    try:
        orphan.manifest["expiresAt"]=time.time()-1
        orphan._write_manifest()
        outcome=reap_expired(config)
        if orphan.path.exists() or outcome["quarantined"]:
            raise AssertionError("expired owned slot not reclaimed")
    finally:
        orphan.cleanup()
    checks.append({"gate":"expired manifest recovers abandoned slot","status":"pass"})
    environment = {
        "hostPlatform": sys.platform,
        "hostOs": os.name,
        **measured_isolation,
    }
    return {"dialect":dialect,"image":config.images[dialect],"status":"pass","checks":checks,"environment":environment,"scope":"SQL worker only; Hydro queue/record/UI integration is a separate gate"}


def run_catalog(config: SlotConfig, dialect: str, root: Path) -> dict:
    capability=preflight(config,dialect)
    if not capability["available"]:raise JudgeError(capability["reasonCode"])

    def validate_problem(path: Path) -> dict:
        manifest=json.loads(path.read_text(encoding="utf-8"))
        result=execute_job(manifest_job(manifest,dialect,manifest["referenceSolutions"][dialect]),config)
        if result["verdict"]!="AC":
            raise AssertionError(f"{path.parent.name}: reference {result['verdict']}/{result['reasonCode']}")
        mutant_results=[]
        for mutant in manifest["mutantSolutions"][dialect]:
            bad=execute_job(manifest_job(manifest,dialect,mutant,"submit"),config)
            if bad["verdict"]!="WA":
                raise AssertionError(f"{path.parent.name}: mutant expected WA, received {bad['verdict']}/{bad['reasonCode']}")
            mutant_results.append(bad["verdict"])
        return {"problem":path.parent.name,"reference":"AC","mutants":mutant_results,"runtime":result.get("runtime")}

    paths=sorted(root.glob("*/manifest.json"))
    workers=max(1,min(4,int(os.environ.get("CODENAVI_SQL_CATALOG_WORKERS","4"))))
    with ThreadPoolExecutor(max_workers=workers,thread_name_prefix="sql-catalog") as pool:
        checks=list(pool.map(validate_problem,paths))
    if len(checks)!=20:raise AssertionError(f"Expected 20 manifests, found {len(checks)}")
    return {"status":"pass","dialect":dialect,"parallelism":workers,"checks":checks,"scope":"Native reference/mutant validation; publication still requires platform ACL/digest certification"}
