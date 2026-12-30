#!/bin/sh
# Amplify's edge rejects the long routing rules that its Next.js adapter 1.1.1
# generates (up to 4000 characters), so lower that limit before building.
# Remove this script once a newer adapter deploys without it.
set -eu
npm install --prefix /tmp/adapter @aws-amplifygen3/adapter-nextjs@1.1.1
package=/tmp/adapter/node_modules/@aws-amplifygen3/adapter-nextjs
sed -i 's/ARTIFACT_ROUTE_MAX_PATTERN_CHARS = 4e3/ARTIFACT_ROUTE_MAX_PATTERN_CHARS = 1500/' \
  "$package"/dist/bundle/adapter.mjs "$package"/dist/bundle/opennext/*.mjs
grep -q 'ARTIFACT_ROUTE_MAX_PATTERN_CHARS = 1500' "$package"/dist/bundle/opennext/cli.mjs
/tmp/adapter/node_modules/.bin/adapter-nextjs
