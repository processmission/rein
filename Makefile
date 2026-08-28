.PHONY: build run test lint

build:
	@pnpm build

run: build
	@./dist/bin.js $(ARGS)

test:
	@pnpm test

lint:
	@pnpm lint
