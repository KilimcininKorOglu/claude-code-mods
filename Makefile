MARKETPLACE   := .claude-plugin/marketplace.json
TEMPLATE      := templates/mod
PLUGINS       := $(wildcard plugins/*)
TYPES_ARCHIVE := .claude/claude-code-types

.PHONY: help validate test new-mod clean types-archive

help:
	@echo "make validate                        validate the marketplace and every mod (strict)"
	@echo "make test                            run every mod's tests"
	@echo "make new-mod NAME=x DESC='...'       scaffold plugins/x from $(TEMPLATE) and register it"
	@echo "make clean                           remove node_modules and generated types"
	@echo "make types-archive                   keep each Claude Code version's plugin types in $(TYPES_ARCHIVE)/<version>"

validate:
	claude plugin validate --strict .
	@set -e; for p in $(PLUGINS); do claude plugin validate --strict $$p; done
	sh scripts/validate-dependents.sh
	@set -e; for f in plugins/*/types/sidebar.d.ts; do \
		cmp -s plugins/sidebar/types/index.d.ts $$f || { echo "$$f differs from plugins/sidebar/types/index.d.ts"; exit 1; }; \
	done
	@set -e; for f in plugins/*/types/gemini.d.ts; do \
		cmp -s plugins/gemini-core/types/index.d.ts $$f || { echo "$$f differs from plugins/gemini-core/types/index.d.ts"; exit 1; }; \
	done

test:
	@set -e; for p in $(PLUGINS); do \
		if [ -d $$p/tests ]; then claude plugin test $$p; fi; \
	done

new-mod:
	@test -n "$(NAME)" || { echo "NAME is required"; exit 1; }
	@test -n "$(DESC)" || { echo "DESC is required"; exit 1; }
	@echo "$(NAME)" | grep -Eq '^[a-z0-9][a-z0-9-]*$$' || { echo "NAME must be kebab-case"; exit 1; }
	@test ! -e plugins/$(NAME) || { echo "plugins/$(NAME) already exists"; exit 1; }
	mkdir -p plugins
	cp -R $(TEMPLATE) plugins/$(NAME)
	find plugins/$(NAME) -type f -exec perl -pi -e 's/MOD_NAME/$$ENV{NAME}/g; s/MOD_DESCRIPTION/$$ENV{DESC}/g' {} +
	jq --arg n "$(NAME)" --arg d "$(DESC)" \
		'.plugins += [{name: $$n, source: ("./plugins/" + $$n), description: $$d, category: "development", tags: ["mods", "function-hooks", "hooks-module"]}]' \
		$(MARKETPLACE) > $(MARKETPLACE).tmp && mv $(MARKETPLACE).tmp $(MARKETPLACE)

new-mod: export NAME := $(NAME)
new-mod: export DESC := $(DESC)

clean:
	rm -rf node_modules plugins/*/node_modules plugins/*/.claude/types templates/mod/.claude/types

# The engine rewrites each mod's .claude-plugin/types with the running version whenever it loads the mod,
# so an older version's types survive only in this archive. The version comes from the file's first line;
# a copy goes to a temporary name first, so an interrupted run never leaves a partial version behind.
types-archive:
	@set -e; mkdir -p $(TYPES_ARCHIVE); \
	for f in plugins/*/.claude-plugin/types/claude-code/index.d.ts $(TEMPLATE)/.claude-plugin/types/claude-code/index.d.ts; do \
		[ -f "$$f" ] || continue; \
		v=$$(sed -n '1s|^// Written by Claude Code \([0-9][0-9.]*[0-9]\)\.$$|\1|p' "$$f"); \
		[ -n "$$v" ] || { echo "$$f: no version on its first line"; exit 1; }; \
		[ -e "$(TYPES_ARCHIVE)/$$v" ] && continue; \
		tmp="$(TYPES_ARCHIVE)/.$$v.tmp"; rm -rf "$$tmp"; \
		cp -R "$$(dirname "$$(dirname "$$f")")" "$$tmp"; mv "$$tmp" "$(TYPES_ARCHIVE)/$$v"; \
		echo "archived $$v from $$f"; \
	done
