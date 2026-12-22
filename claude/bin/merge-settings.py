#!/usr/bin/env python3
"""JSON merge helper for install.ps1 (stdlib only, run with: py -3 -I merge-settings.py ...).

  merge-settings.py settings    <target.json> <example.json> <home> [--dry-run]
      Merges a Claude settings example into the target: __HOME__ becomes <home> (forward slashes);
      hook entries are appended to the target's event arrays unless a hook with the same command
      string is already there; statusLine is set to the example's; every other key is kept.
  merge-settings.py add-missing <target.json> <example.json> [--dry-run]
      Adds the top-level keys of the example that the target lacks. Existing values are never touched.

A missing target is created from the example. An existing target that changes is first copied to
<target>.bak-<yyyyMMdd-HHmmss>. Output is UTF-8 without BOM, indent 2, key order kept.
--dry-run writes nothing and prints a diff. Exit code 0 on success, 2 on bad input."""
import copy
import difflib
import json
import os
import shutil
import sys
from datetime import datetime


def load(path):
    with open(path, encoding="utf-8-sig") as fh:
        return json.load(fh)


def dump(data):
    return json.dumps(data, indent=2, ensure_ascii=False) + "\n"


def merge_settings(target, example):
    """Returns the list of human-readable changes; mutates target."""
    changes = []
    for event, entries in example.get("hooks", {}).items():
        arr = target.setdefault("hooks", {}).setdefault(event, [])
        have = {h.get("command") for e in arr for h in e.get("hooks", [])}
        for entry in entries:
            new = [h for h in entry.get("hooks", []) if h.get("command") not in have]
            if not new:
                continue
            added = copy.deepcopy(entry)
            added["hooks"] = new
            arr.append(added)
            for h in new:
                have.add(h.get("command"))
                changes.append(f"hooks.{event}: add {h.get('command')}")
    if "statusLine" in example and target.get("statusLine") != example["statusLine"]:
        old = target.get("statusLine")
        changes.append("statusLine: " + ("set" if old is None else f"replace {json.dumps(old, ensure_ascii=False)}"))
        target["statusLine"] = copy.deepcopy(example["statusLine"])
    return changes


def add_missing(target, example):
    changes = []
    for k, v in example.items():
        if k not in target:
            target[k] = copy.deepcopy(v)
            changes.append(f"add key {k}")
    return changes


def main(argv):
    dry = "--dry-run" in argv
    args = [a for a in argv if a != "--dry-run"]
    if len(args) < 3 or args[0] not in ("settings", "add-missing"):
        print(__doc__)
        return 2
    mode, target_path, example_path = args[0], args[1], args[2]
    if mode == "settings":
        if len(args) < 4:
            print("settings mode needs <home>")
            return 2
        home = args[3].replace("\\", "/").rstrip("/")
        with open(example_path, encoding="utf-8-sig") as fh:
            example = json.loads(fh.read().replace("__HOME__", home))
    else:
        example = load(example_path)

    exists = os.path.exists(target_path)
    old_text = ""
    if exists:
        with open(target_path, encoding="utf-8-sig") as fh:
            old_text = fh.read()
        try:
            target = json.loads(old_text)
        except ValueError as e:
            print(f"error   {target_path} is not valid JSON: {e}")
            return 2
        if not isinstance(target, dict):
            print(f"error   {target_path} is not a JSON object")
            return 2
    else:
        target = {}

    changes = merge_settings(target, example) if mode == "settings" else add_missing(target, example)
    if not exists:
        changes.insert(0, "create file")
    if not changes:
        print(f"keep    {target_path} (nothing to change)")
        return 0

    new_text = dump(target)
    for c in changes:
        print(f"change  {c}")
    if dry:
        diff = difflib.unified_diff(old_text.splitlines(), new_text.splitlines(),
                                    "current", "merged", lineterm="", n=2)
        print(f"would update {target_path}")
        for line in diff:
            print(line)
        return 0

    os.makedirs(os.path.dirname(os.path.abspath(target_path)), exist_ok=True)
    if exists:
        bak = f"{target_path}.bak-{datetime.now():%Y%m%d-%H%M%S}"
        shutil.copy2(target_path, bak)
        print(f"backup  {bak}")
    with open(target_path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(new_text)
    print(f"update  {target_path}")
    return 0


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    sys.exit(main(sys.argv[1:]))
