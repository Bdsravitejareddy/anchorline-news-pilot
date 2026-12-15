# Mock trades on real prices, 1–14 Dec 2026

`fetch.py` downloads daily bars (Yahoo Finance chart API, public) for 20 large US stocks and SPY.
`backtest.py` applies a price-only proxy of the strategy: buy at the open when a stock gaps down 4% or more
(max 4 per day, 7% target size capped at 5%), stop-loss −4%, take-profit +8%, sell within 3 trading days.
It uses no news, so it tests the price pattern the news strategy relies on, not the news selection itself.
Result: 9 trades, 2 winners, −1.13% vs SPY −5.18% over the same two weeks. Small sample; not evidence of an edge.
