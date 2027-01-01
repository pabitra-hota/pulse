#!/bin/sh
set -e
cd "$(dirname "$0")/.."
mkdir -p download
rm -f download/pulse.zip
zip -rqX download/pulse.zip manifest.json background content icons lib onboarding popup LICENSE NOTICE -x '*.DS_Store'
ls -l download/pulse.zip
