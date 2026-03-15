# nado-cli

Command-line interface for the [Nado Protocol](https://nado.xyz) — perpetual futures and spot trading on the Ink blockchain.

## Installation

```bash
npm install -g @nadohq/nado-cli
```

Or run without installing:

```bash
npx @nadohq/nado-cli --help
# or
bunx @nadohq/nado-cli --help
```

## Setup

### Prerequisites

- **Node.js** 18+ (or [Bun](https://bun.sh))
- A Nado account with a wallet private key (required for account queries and trading)

### Install from source

```bash
git clone <repo-url> && cd nado-cli
bun install     # or npm install
bun run build   # or npm run build
```

Link the binary globally so `nado` is available anywhere:

```bash
npm link
# or
bun link
```

### Verify installation

```bash
nado --version
nado --help
```

## Configuration

Settings are resolved with this precedence: **CLI flags > environment variables > config file > defaults**.

### Config file

Create `~/.config/nado/config.toml`:

```toml
[default]
data_env = "nadoMainnet"        # nadoMainnet | nadoTestnet
subaccount_name = "default"

[credentials]
private_key = "0x..."
subaccount_owner = "0x..."      # only needed when using a linked signer

[credentials.testnet]           # optional override for testnet
private_key = "0x..."
```

### Environment variables

| Variable | Description |
|---|---|
| `DATA_ENV` | `nadoMainnet` or `nadoTestnet` |
| `PRIVATE_KEY` | Wallet private key |
| `SUBACCOUNT_OWNER` | Explicit subaccount owner address |
| `SUBACCOUNT_NAME` | Subaccount name (default: `"default"`) |
| `RPC_URL` | Custom RPC endpoint |
| `NADO_FORMAT` | Default output format: `table` or `json` |

### Global CLI flags

```
--format <format>       Output format: table or json
--network <network>     Data environment: nadoMainnet or nadoTestnet
--owner <address>       Subaccount owner address
--subaccount <name>     Subaccount name
-y, --force             Skip confirmation prompts
```

Output defaults to `table` in a terminal (TTY) and `json` when piped.

## Commands

### Trading

#### Perps (long / short)

```bash
nado trade long BTC 0.01                     # Market long BTC-PERP
nado trade short ETH 0.5 -p 2500            # Limit short ETH-PERP @ $2500
nado trade long SOL 10 -m isolated --leverage 5  # 5x isolated long
nado trade short BTC 0.01 --tif post_only -p 70000  # Post-only limit
```

#### Spot (buy / sell)

```bash
nado trade buy BTC 0.1                       # Market buy BTC spot
nado trade sell ETH 1.0                      # Market sell ETH spot
nado trade buy BTC 0.05 -p 65000            # Limit buy BTC spot @ $65000
nado trade sell ETH 2.0 --no-borrow         # Sell without borrowing
```

Market resolution is type-aware: `long`/`short` resolve to perp markets, `buy`/`sell` resolve to spot markets. Use exact product IDs or full market names (e.g. `BTC-PERP`, `ETH`) to be explicit.

#### Other trade commands

```bash
nado trade close BTC                         # Close a position
nado trade close-all                         # Close all positions
nado trade cancel BTC <digest>               # Cancel specific order
nado trade cancel-all BTC                    # Cancel all orders on a market
nado trade twap BTC long 0.1 10              # TWAP long 0.1 BTC over 10min
nado trade trigger BTC long 0.01 --trigger-price 60000 --trigger-type oracle_price_below
```

### Market data

```bash
nado market markets                          # List all available markets
nado market price 2                          # BTC-PERP best bid/ask
nado market prices 2 4 8                     # Multiple markets at once
nado market orderbook 2 --depth 20           # Orderbook depth
nado market candles 2 --period 3600 --limit 10  # 1h OHLCV candles
nado market funding 2                        # Current funding rate
nado market tickers                          # 24h tickers for all markets
nado market tickers --market perp            # Perp tickers only
```

### Account

All account commands use your configured wallet. Override with `--owner <address>`.

```bash
nado account summary                         # Balances, health, positions
nado account positions                       # Isolated margin positions
nado account orders 2 4                      # Open orders for products 2 and 4
nado account history --limit 50              # Recent filled/cancelled orders
nado account history --product-ids 2,4       # Filter by market
nado account fees                            # Maker/taker fee rates
nado account stats                           # 30-day trading statistics
nado account stats --days 7                  # Weekly stats
```

### Output formats

```bash
nado market price 2                          # Table (default in terminal)
nado market price 2 --format json            # JSON
nado market price 2 --format json | jq .bid  # Pipe-friendly
```

### Interactive shell

```bash
nado shell
```

Starts an interactive REPL with tab completion and persistent history. Commands are the same as the CLI but without the `nado` prefix:

```
nado> market price 2
┌─────────┬───────┬───────┐
│ Product │ Bid   │ Ask   │
├─────────┼───────┼───────┤
│ 2       │ 72410 │ 72411 │
└─────────┴───────┴───────┘
nado> account fees
nado> help
nado> exit
```

Shell-specific commands: `help`, `clear`, `exit`/`quit`.

## Product IDs

Spot products have even IDs (0, 2, 4…). Perp products have odd IDs (1, 3, 5…). Product 0 is USDT0 (the quote token).

Use `nado market markets` to list all product IDs.

## Development

```bash
bun run dev          # Watch mode (rebuilds on change)
bun run typecheck    # Type checking
bun run lint         # Lint + format
bun run build        # Production build
```
