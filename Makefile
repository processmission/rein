.PHONY: build cli run test lint

build:
	@pnpm build

cli: build
	@./dist/bin.js $(ARGS)

run: cli

test:
	@pnpm test

lint:
	@pnpm lint
