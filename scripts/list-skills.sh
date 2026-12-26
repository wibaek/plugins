set -eu
cd "$(dirname "$0")/.."

exec awk '
function fail(message) {
    print ARGV[count + 1] ": " message > "/dev/stderr"
    failed = 1
    exit 1
}
FNR == 1 {
    if (FILENAME != ARGV[count + 1]) fail("empty file or unclosed front matter")
    if ($0 !~ /^---[[:space:]]*$/) fail("missing front matter")
    name = ""
    next
}
/^name:/ {
    if (name != "" || $0 !~ /^name:[[:blank:]]+[a-z0-9-]+[[:space:]]*$/)
        fail("expected one plain skill name")
    name = $2
    sub(/\r$/, "", name)
}
/^---[[:space:]]*$/ {
    if (name == "") fail("missing skill name")
    if (name in seen) fail("duplicate skill name: " name)
    seen[name] = 1
    names[++count] = name
    nextfile
}
END {
    if (failed) exit 1
    if (count != ARGC - 1) fail("empty file or unclosed front matter")
    for (i = 1; i <= count; i++) print names[i]
}
' ./*/skills/*/SKILL.md
