import { sourceUrl } from '../landing/links'

// Resolve GitHub's published release redirect without downloading the release page.
const findRelease = String.raw`ONCALL_TAG=$(curl -fsS -o /dev/null -w '%{redirect_url}\n' ${sourceUrl}/releases/latest | sed -nE 's|^.*/releases/tag/(v[0-9]+\.[0-9]+\.[0-9]+)$|\1|p') && test -n "$ONCALL_TAG"`
export const cloneRelease = `${findRelease} && mkdir run-oncall && cd run-oncall && git init -q && git remote add origin ${sourceUrl} && git fetch --quiet --depth 1 origin tag "$ONCALL_TAG" && git checkout --quiet --detach "refs/tags/$ONCALL_TAG"`
export const releaseInstall = `${cloneRelease} && curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev --host localhost`
export const releaseNodeStart = `${cloneRelease} && npx -y @runeditrun/rer dev --host localhost`
