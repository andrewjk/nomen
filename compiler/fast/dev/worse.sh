#!/bin/bash
# worse.sh [N]: programs that were ok in suite.keep and aren't now, grouped by the message
cd "$(dirname "$0")/../build"
join <(awk '{print $2,$1}' suite.keep | sort) <(awk '{print $2,$1}' suite.txt | sort) | awk '($2=="ok" && $3!="ok")' | awk '{print $1}' | while read n; do echo "$(grep -m1 "^Error" sx/$n.log | cut -c1-110) @ $(grep -m1 "^  | " sx/$n.log | cut -c4-90) @ $n"; done | sort > worse.txt
wc -l worse.txt; awk -F@ '{print $1}' worse.txt | sed "s/'[^']*'/X/g" | sort | uniq -c | sort -rn
