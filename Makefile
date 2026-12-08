MARKETPLACE   := .claude-plugin/marketplace.json
TEMPLATE      := templates/mod
PLUGINS       := $(wildcard plugins/*)
TYPES_ARCHIVE := .claude/claude-code-types
ICONS         := icons

.PHONY: help validate test new-mod clean types-archive icons

help:
	@echo "make validate                        validate the marketplace and every mod (strict)"
	@echo "make test                            run every mod's tests"
	@echo "make new-mod NAME=x DESC='...'       scaffold plugins/x from $(TEMPLATE) and register it"
	@echo "make clean                           remove node_modules and generated types"
	@echo "make types-archive                   keep each Claude Code version's plugin types in $(TYPES_ARCHIVE)/<version>"
	@echo "make icons                           render $(ICONS)/<mod>.svg to each mod's .claude-plugin/icon.png (needs rsvg-convert)"

validate:
	claude plugin validate --strict .
	@set -e; for p in $(PLUGINS); do claude plugin validate --strict $$p; done
	@set -e; for p in $(PLUGINS); do \
		m=$$(basename $$p); \
		[ -f $(ICONS)/$$m.svg ] || { echo "$(ICONS)/$$m.svg is missing"; exit 1; }; \
		[ -f $$p/.claude-plugin/icon.png ] || { echo "$$p/.claude-plugin/icon.png is missing (make icons)"; exit 1; }; \
	done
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
	cp $(ICONS)/_template.svg $(ICONS)/$(NAME).svg
	find plugins/$(NAME) -type f ! -name '*.png' -exec perl -pi -e 's/MOD_NAME/$$ENV{NAME}/g; s/MOD_DESCRIPTION/$$ENV{DESC}/g' {} +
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

# The validator takes a mod's listing icon from .claude-plugin/icon.png: a square PNG of 512 to 2048 px,
# never an SVG. The SVG in $(ICONS)/ is the source; each PNG is written to a temporary name first, so an
# interrupted run never leaves a partial icon behind.
icons:
	@command -v rsvg-convert >/dev/null || { echo "rsvg-convert is required (brew install librsvg)"; exit 1; }
	@set -e; for d in $(PLUGINS) $(TEMPLATE); do \
		m=$$(basename $$d); [ "$$d" = "$(TEMPLATE)" ] && m=_template; \
		s=$(ICONS)/$$m.svg; [ -f "$$s" ] || { echo "$$s is missing"; exit 1; }; \
		t=$$d/.claude-plugin/.icon.png.tmp; \
		rsvg-convert -w 512 -h 512 -o "$$t" "$$s"; mv "$$t" $$d/.claude-plugin/icon.png; \
	done
