# In a login session with a password prompt: what each version of the look says, and how often a prompt comes up.
cd "$1"
S=${XDG_SESSION_ID:-$(loginctl list-sessions --no-legend | awk '$3=="person"{print $1}' | tail -1)}
rm -f /tmp/prompts.log /tmp/agent.ready
python3 agent.py "$S" 2>/tmp/agent.err & A=$!
for _ in $(seq 50); do [ -e /tmp/agent.ready ] && break; sleep 0.2; done
[ -e /tmp/agent.ready ] || echo "    no prompt stand-in: $(tail -1 /tmp/agent.err)"
for v in look look-guard; do
  : > /tmp/prompts.log
  said=$(./node $v.cjs)
  echo "    $([ $v = look ] && echo 'as it is' || echo 'asking polkit first'): $said"
  echo "      password prompts raised: $(wc -l < /tmp/prompts.log) $(sort /tmp/prompts.log | uniq -c | tr '\n' ';')"
done
kill $A
