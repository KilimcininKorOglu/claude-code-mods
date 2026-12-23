.PHONY: install lint validate test check

install:
	npm install

lint:
	npx eslint --max-warnings 0 .

# --strict fails on warnings, and type errors against the running build's types are warnings.
validate:
	claude plugin validate --strict .

# The script's tests run whole probes in tmux, with a stub in the place of claude.
test:
	claude plugin test .
	python3 -B -m unittest discover -s tests -p '*_test.py'

check: lint validate test
