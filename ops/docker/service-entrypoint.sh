#!/bin/sh
# Container entrypoint for the Node services. Runs one package.json script of
# services/$WHISTLE_SERVICE directly, so pnpm does not stay resident and eat into
# the memory limit. Extra arguments are appended to the script command.
set -eu

: "${WHISTLE_SERVICE:?WHISTLE_SERVICE is not set}"
script="${WHISTLE_SCRIPT:-start}"
service_dir="/app/services/${WHISTLE_SERVICE}"

cd "${service_dir}"

command="$(node -e '
const name = process.argv[1];
const scripts = JSON.parse(require("node:fs").readFileSync("package.json", "utf8")).scripts ?? {};
if (!scripts[name]) {
  console.error(`services/${process.env.WHISTLE_SERVICE} has no "${name}" script`);
  process.exit(64);
}
process.stdout.write(scripts[name]);
' "${script}")"

PATH="${service_dir}/node_modules/.bin:/app/node_modules/.bin:${PATH}"
export PATH

# The tsx CLI runs the program in a second Node process. Loading tsx as a hook keeps one
# process per container, which roughly halves resident memory under the tight limits.
case "${command}" in
  "tsx "*) command="node --import tsx ${command#tsx }" ;;
esac

case "${command}" in
  *[\;\&\|]*) exec /bin/sh -c "${command} \"\$@\"" sh "$@" ;;
  *) exec /bin/sh -c "exec ${command} \"\$@\"" sh "$@" ;;
esac
