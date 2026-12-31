# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Arthur Tumanyan
#
# make           the plugin for Chrome and Firefox, unpacked, in build/
# make dist      the two packages, the source for Mozilla's review and SHA256SUMS in dist/
# make check     the full check set
# make sign      signs dist/SHA256SUMS with the OpenPGP key SIGN_KEY
#
# UPDATE_URL and UPDATE_KEY are the address of the signed list releases and the key they need
# FIREFOX_UPDATES is the address where Firefox looks for newer versions of a package that titer hands
# out itself; the package for addons.mozilla.org must not have one.
# FIREFOX_DNR and SUFFIXES let `make check` judge the rules with Firefox's own code (tests/rules.test.mjs).

OUT ?= build/plugin
UPDATE_URL ?= https://adblock.titer.network/lists
UPDATE_KEY ?= lists/lists-2026.pub
FIREFOX_UPDATES ?=
SIGN_KEY ?= 162CB4139CC7C77F0130CA89A29435275BEECF2B
VERSION = $(shell node -p 'JSON.parse(require("fs").readFileSync("src/manifest.json", "utf8")).version')

all: $(OUT)/report.json

# What a build depends on beside the contents of its files: the addresses, the key and which files there are.
INPUTS = { echo '$(UPDATE_URL) $(UPDATE_KEY) $(FIREFOX_UPDATES)'; cat $(UPDATE_KEY); find src shapes tools lists -type f | LC_ALL=C sort; }
$(OUT).inputs: FORCE
	@mkdir -p $(dir $(OUT))
	@$(INPUTS) | cmp -s - $@ || $(INPUTS) > $@

$(OUT)/report.json: $(OUT).inputs $(shell find src shapes tools lists -type f) LICENSE THIRD-PARTY-NOTICES
	node tools/build.mjs $(OUT) $(UPDATE_URL) $(UPDATE_KEY) $(FIREFOX_UPDATES)

# The files in a package carry the time of the last change to what it is made of, so that the same source gives the same package.
STAMP = $(shell git log -1 --format=%ct -- src lists shapes tools 2>/dev/null || echo 1767225600)
FILES = find . -type f

# The source archive is that of the last commit, so the packages have to be of the same. A copy without git has only itself.
committed:
	@test -e .git || exit 0; changes=$$(git status --porcelain) && test -z "$$changes" || { echo "there are changes that are not committed: the packages and the source archive would differ" >&2; exit 1; }

dist: committed all
	rm -rf dist build/source
	mkdir -p dist build/source
	find $(OUT)/chrome $(OUT)/firefox -exec touch -d @$(STAMP) {} +
	cd $(OUT)/chrome && $(FILES) ! -path './_metadata/*' | LC_ALL=C sort | TZ=UTC zip -q -X $(CURDIR)/dist/titer-chrome-$(VERSION).zip -@
	cd $(OUT)/firefox && $(FILES) | LC_ALL=C sort | TZ=UTC zip -q -X $(CURDIR)/dist/titer-firefox-$(VERSION).xpi -@
	git archive --prefix=titer-browser-plugin-$(VERSION)/ HEAD | tar -x -C build/source
	cd build/source && zip -q -X -r $(CURDIR)/dist/titer-browser-plugin-$(VERSION)-source.zip .
	cd dist && sha256sum * > SHA256SUMS

sign:
	cd dist && gpg --yes --armor --local-user $(SIGN_KEY) --detach-sign SHA256SUMS


node_modules: package.json
	npm install --no-audit --no-fund
	touch $@

check: all node_modules
	npx eslint .
	BUILD=$(OUT) node --test tests/*.test.mjs

clean:
	rm -rf build dist

.PHONY: all dist sign check clean committed FORCE
