.PHONY: help start stop deploy deploy-one test clean status upgrade frontend init-data dev dev-full dev-local check-motoko logs

NETWORK ?= local

help:
	@echo "HomeGentic — Available commands:"
	@echo "  make start               Start local ICP network"
	@echo "  make stop                Stop local ICP network"
	@echo "  make deploy              Deploy all canisters (local)"
	@echo "  make deploy-one CANISTER=<name>  Deploy a single canister"
	@echo "  make test                Run backend tests"
	@echo "  make frontend            Start frontend dev server"
	@echo "  make status              Show canister status"
	@echo "  make upgrade             Upgrade all canisters"
	@echo "  make dev-local           Deploy auth + property + job only (fast local dev)"
	@echo "  make dev                 Start network, deploy canisters, and run frontend"
	@echo "  make dev-full            Full local stack: network + canisters + frontend + voice + dashboard"
	@echo "  make clean               Clean local ICP state"
	@echo "  make check-motoko        Compile-check all Motoko canisters (no network needed)"
	@echo "  make logs                Tail recent logs for all 7 key canisters"

dev:
	icp network start -d && bash scripts/deploy.sh && cd frontend && npm run dev

dev-full:
	bash scripts/dev.sh

start:
	icp network start -d

stop:
	icp network stop

deploy:
	bash scripts/deploy.sh $(NETWORK)

deploy-one:
	@test -n "$(CANISTER)" || (echo "Usage: make deploy-one CANISTER=<canister_name>  e.g. make deploy-one CANISTER=payment" && exit 1)
	bash scripts/deploy-one.sh $(CANISTER) $(NETWORK)

test:
	bash scripts/test-backend.sh

dev-local:
	bash scripts/deploy-dev.sh

frontend:
	@bash scripts/check-backend.sh
	@lsof -ti:3000 | xargs kill -15 2>/dev/null || true
	cd frontend && npm run dev

status:
	bash scripts/status.sh

upgrade:
	bash scripts/upgrade.sh

clean:
	bash scripts/cleanup.sh

init-data:
	bash scripts/init-test-data.sh

check-motoko:
	@grep "^  - name:" icp.yaml | awk '{print $$3}' | grep -v "^frontend$$" | \
	  while read -r c; do echo "=== $$c ==="; icp build "$$c" || exit 1; done

logs:
	@for c in sensor auth job property ai_proxy payment monitoring; do \
	  echo "=== $$c ==="; icp canister logs $$c -e $(NETWORK) 2>&1 | tail -50; \
	done
