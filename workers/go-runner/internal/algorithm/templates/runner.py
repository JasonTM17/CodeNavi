"""CodeNavi harness v1. This runs only inside the contestant sandbox.

Its result is untrusted. It contains no expected output and decides no verdict.
"""
import importlib.util
import json
import math
import os
from collections import deque


class ListNode:
    def __init__(self, val=0, next=None):
        self.val, self.next = val, next


class TreeNode:
    def __init__(self, val=0, left=None, right=None):
        self.val, self.left, self.right = val, left, right


_base = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(_base, "contract.json"), encoding="utf-8") as stream:
    contract = json.load(stream)
limits = {"maxDepth": 64, "maxElements": 100000, "maxStringBytes": 262144, "maxBytes": 1048576, "maxOperations": 10000}
limits.update(contract.get("limits", {}))


def decode(value, typ):
    if isinstance(typ, str):
        return int(value["$int64"]) if typ == "int64" else value
    kind = typ["kind"]
    if kind == "nullable":
        return None if value is None else decode(value, typ["value"])
    if kind == "array":
        return [decode(v, typ["items"]) for v in value]
    if kind == "record":
        return {k: decode(value[k], t) for k, t in typ["fields"].items()}
    if kind == "linked_list":
        head = None
        for item in reversed(value):
            head = ListNode(decode(item, typ["items"]), head)
        return head
    if kind == "binary_tree":
        if not value:
            return None
        root = TreeNode(decode(value[0], typ["items"]))
        queue, index = deque([root]), 1
        while queue and index < len(value):
            node = queue.popleft()
            for side in ("left", "right"):
                if index < len(value):
                    if value[index] is not None:
                        child = TreeNode(decode(value[index], typ["items"]))
                        setattr(node, side, child)
                        queue.append(child)
                    index += 1
        return root
    raise ValueError("Unsupported declared type")


def encode(value, typ, active=None, depth=0, budget=None):
    active = set() if active is None else active
    budget = [0] if budget is None else budget
    budget[0] += 1
    if depth > limits["maxDepth"] or budget[0] > limits["maxElements"]:
        raise ValueError("Output complexity limit")
    if isinstance(typ, str):
        if typ in ("void", "null"):
            if typ == "null" and value is not None:
                raise ValueError("Expected null")
            return None
        if typ == "int64":
            if type(value) is not int or not -(2**63) <= value < 2**63:
                raise ValueError("Invalid int64")
            return {"$int64": str(value)}
        if typ == "int32" and (type(value) is not int or not -(2**31) <= value < 2**31):
            raise ValueError("Invalid int32")
        if typ == "boolean" and type(value) is not bool:
            raise ValueError("Invalid boolean")
        if typ == "float64" and (type(value) not in (int, float) or not math.isfinite(value)):
            raise ValueError("Invalid float64")
        if typ == "string" and (not isinstance(value, str) or len(value.encode("utf-8")) > limits["maxStringBytes"]):
            raise ValueError("Invalid string")
        return value
    kind = typ["kind"]
    if kind == "nullable":
        return None if value is None else encode(value, typ["value"], active, depth + 1, budget)
    identity = id(value)
    if identity in active:
        raise ValueError("Cyclic output")
    active.add(identity)
    try:
        if kind == "array":
            if not isinstance(value, list) or len(value) > limits["maxElements"]:
                raise ValueError("Invalid array")
            return [encode(v, typ["items"], active, depth + 1, budget) for v in value]
        if kind == "record":
            if not isinstance(value, dict) or set(value) != set(typ["fields"]):
                raise ValueError("Invalid record")
            return {k: encode(value[k], t, active, depth + 1, budget) for k, t in typ["fields"].items()}
        if kind == "linked_list":
            result, seen = [], set()
            node = value
            while node is not None:
                if id(node) in seen or len(seen) >= limits["maxElements"]:
                    raise ValueError("Cyclic or oversized list")
                seen.add(id(node))
                result.append(encode(node.val, typ["items"], active, depth + 1, budget))
                node = node.next
            return result
        if kind == "binary_tree":
            if value is None:
                return []
            result, queue, seen = [], deque([value]), set()
            while queue:
                node = queue.popleft()
                if node is None:
                    result.append(None)
                    continue
                if id(node) in seen or len(seen) >= limits["maxElements"]:
                    raise ValueError("Cyclic or oversized tree")
                seen.add(id(node))
                result.append(encode(node.val, typ["items"], active, depth + 1, budget))
                queue.extend((node.left, node.right))
            while result and result[-1] is None:
                result.pop()
            return result
        raise ValueError("Unsupported declared type")
    finally:
        active.remove(identity)


module_spec = importlib.util.spec_from_file_location("submission", os.path.join(_base, "submission.py"))
module = importlib.util.module_from_spec(module_spec)
module.ListNode, module.TreeNode = ListNode, TreeNode
module_spec.loader.exec_module(module)
import sys
raw = sys.stdin.buffer.read(limits["maxBytes"] + 1)
if len(raw) > limits["maxBytes"]:
    raise ValueError("Input byte limit")
data = json.loads(raw)
envelope = {"protocol": 1}
if contract["mode"] == "function":
    params = contract["parameters"]
    args = [decode(v, p["type"]) for v, p in zip(data, params)]
    inv = contract["invocation"]
    if inv["kind"] == "function":
        target = getattr(module, inv["functionName"])
    else:
        cls = getattr(module, inv["className"])
        target = getattr(cls if inv.get("static") else cls(), inv["methodName"])
    value = target(*args)
    mutation = contract.get("mutation", {"kind": "none", "arguments": []})
    if mutation["kind"] != "arguments":
        envelope["value"] = encode(value, contract["returns"])
    if mutation["kind"] != "none":
        envelope["arguments"] = [encode(args[i], params[i]["type"]) for i in mutation["arguments"]]
else:
    methods = {m["name"]: m for m in contract["methods"]}
    cls = getattr(module, contract["className"])
    instance = cls(*[decode(v, p["type"]) for v, p in zip(data["arguments"][0], contract["constructorParameters"])])
    results = [None]
    for name, values in zip(data["operations"][1:], data["arguments"][1:]):
        method = methods[name]
        args = [decode(v, p["type"]) for v, p in zip(values, method["parameters"])]
        results.append(encode(getattr(instance, name)(*args), method["returns"]))
    envelope["value"] = results
output = json.dumps(envelope, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
if len(output) > limits["maxBytes"]:
    raise ValueError("Output byte limit")
with open("result.json", "wb") as stream:
    stream.write(output)
