#!/usr/bin/env bash
# Stand-in for `claude -p ... --output-format json --json-schema ...` in tests.
# Reads the item JSON on stdin, sleeps STUB_SLEEP seconds, prints a result shaped like
# Claude Code's JSON output (structured_output holds the finding).
set -u
item=$(cat)
title=$(printf '%s' "$item" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).title||"")}catch{console.log("")}})')
sleep "${STUB_SLEEP:-5}" &
wait $!
node -e '
const title = process.argv[1];
console.log(JSON.stringify({type:"result",subtype:"success",is_error:false,total_cost_usd:0,
  structured_output:{outcome:"partial",summary:"Stub finding for: "+title,
  body:"This finding was produced by the test stub, not a model.",
  evidence:[{label:"Ruche API",url:"https://api.ruche.neorgon.org/v1/skill.md"}]}}));' "$title"
