# User guide

This guide walks through the app from a user's point of view. The UI is available in English and German (language switch in the header and on the login screen); the guide uses the English labels.

- [Concepts](#concepts)
- [Getting started](#getting-started)
- [Net Worth: accounts and assets](#net-worth-accounts-and-assets)
- [Holdings](#holdings)
- [Brokers](#brokers)
- [Recording a month](#recording-a-month)
- [Monthly Data](#monthly-data)
- [Distributions](#distributions)
- [Taxes](#taxes)
- [Performance](#performance)
- [Tax exemption orders](#tax-exemption-orders)
- [Broker CSV import (ING, UmweltBank)](#broker-csv-import-ing-umweltbank)
- [ETF analysis](#etf-analysis)
- [Data & Profile](#data--profile)
- [Admin panel](#admin-panel)
- [Charts](#charts)
- [Arranging tiles](#arranging-tiles)

## Concepts

| Term | Meaning |
|---|---|
| **Account / asset** | Anything with a balance: checking and savings accounts, fixed deposits, a pension contract, P2P loans, a brokerage account. An account stores one balance per month; the overview shows the latest month of each year. |
| **Asset class** | What kind of asset an account is, e.g. cash, ETF, stocks or private pension. You manage the list yourself. Used for the overview by asset class. |
| **Available / unavailable** | Status of an account. *Available* (liquid) money can be used at short notice; *unavailable* (locked) money is tied up, e.g. fixed deposits, pension contracts, brokerage accounts. |
| **Holding** | One security in your portfolio (ETF, stock, fund, other), with a value and a contribution per month. |
| **Contribution** | Money you put into a holding in a month (savings plan or one-off buy; negative for a sale). Return = value − invested capital. |
| **Broker** | The bank or depot a holding is kept at. A broker can be linked to an account, which then mirrors the total value of the broker's holdings. |
| **Monthly entry** | The routine at the start of each month: record the value of every holding. Account balances are kept in the Net Worth table. |

Everything you enter is stored encrypted on the server and is visible only to you. See [security.md](security.md).

## Getting started

After the first login your portfolio is empty. You can:

- **Load sample data (1 click)**: a fictional portfolio from 2015 to 2026 to explore the app. You can delete it later under *Data & Profile → Delete all my data*, or replace it with a JSON import.
- **+ First account** / **+ First holding**: start with your own data.

A typical setup:

1. Create your **accounts** with their year-end balances from past years (Net Worth tab).
2. Create your **brokers** and link each to its brokerage account (Holdings tab → *Manage brokers*).
3. Create your **holdings** with broker, ISIN and savings plan (Holdings tab → *+ Holding*).
4. Optionally **import the order history** from your broker's CSV export, which gives each holding its share count.
5. From then on: **+ Record month** at the start of each month.

![Net worth overview](images/net-worth.png)

## Net Worth: accounts and assets

The Net Worth tab shows:

- **KPIs**: net worth of the latest year with account balances (with the month, e.g. "Oct 2026", while the year is still running) and the change against the year before, available and unavailable totals, current holdings value, and the tax exemption orders.
- **Net worth development**: total, available and unavailable over the years.
- **Allocation**: share of each account in the latest year.
- **Development by asset class** and **net worth by asset class**: the net worth split by your asset classes, over the years and for the latest period (see [Asset classes](#asset-classes)).
- **Asset classes per year**: share of the latest net worth and the change against the year before, then the value of each asset class per year (newest year on the left).
- **Annual capital growth**: net increase per year.
- **Accounts & assets by year**: the full matrix of balances, newest year on the left. Click *Account / asset*, *Status* or *Asset class* to sort the rows (ascending, descending, then back to the original order); the browser remembers the choice.

**Create an account** with *+ Account*: name, status (available/unavailable), asset class, a year and the balance. For the current year the balance is stored for the current month, for past years for December.

**Edit balances** by clicking a cell in the matrix or *Edit* in the account row. The dialog lists one balance per year; *+ Add year* adds older years. Empty fields mean "no value for that year". In the running year a changed balance is saved for the current month, so earlier months keep their balance; in past years it replaces the balance shown (the latest month of that year). Enter a balance only when it changed: the latest entered month counts for the year. You can also rename an account, change its status or asset class, or delete it with all its values.

How the matrix is calculated:
- A past year shows the latest month entered in that year (normally December).
- The running year shows the most recent month entered so far.
- If an account has no value in a year yet, the last earlier balance is carried over and marked with `*`.
- Accounts linked to a broker take the total of that broker's holdings for the month (see [Brokers](#brokers)).

### Asset classes

The asset classes are your own list. A new portfolio starts with Cash, ETF, Stocks, Private pension, P2P loans, Bonds and Crowd invest; *Manage asset classes* (above the asset class table, and next to the asset class field in the account and holding forms) adds, renames and deletes classes. Deleting a class leaves its accounts and holdings unassigned.

Pick the asset class of each account in the account form. Nothing is assigned automatically: accounts without a class are listed as *Not assigned* until you choose one.

An account linked to a broker (a depot, marked with `*` in the asset class column) is split by its holdings: a holding counts with its own asset class if it has one (holding form → *Asset class*), else with the class of the depot account. So a single stock in an ETF depot only needs its own class. The split uses the holding values of the account's month so the asset classes always add up to the net worth. Sold (archived) holdings count only in past years, if they have a value in that month.

## Holdings

![Holdings](images/holdings.png)

The Holdings tab shows the current value of all active holdings, invested capital, total return, the history per holding, the weighting and a return comparison. The table below lists every holding with WKN, broker, share count, weight, invested capital, current value, profit/loss, return and trend. Click any column header to sort (ascending, descending, then back to the original order); empty cells always come last, and *Trend* sorts by the change within the current year. The browser remembers the choice.

**Add a holding** with *+ Holding*:

| Field | Notes |
|---|---|
| Name | Free text, e.g. "MSCI World". |
| WKN / ticker | Optional identifier shown in the table. If you paste an ISIN here, it is moved to the ISIN field. |
| ISIN | Optional, but needed for CSV import matching. Validated (12 characters, check digit). |
| Type | ETF, Stock, Fund, Other. |
| Tax type | *Automatic* follows the type (ETF/Fund = equity fund, Stock = stock, Other = no fund). Choose mixed fund (15 %), real estate fund (60 %) or other fund (0 %) when needed. Decides the partial exemption and the Vorabpauschale on the [Taxes](#taxes) tab. |
| Asset class | Optional. Empty means the class of the depot account the broker is linked to; choose one when the holding belongs elsewhere, e.g. a single stock in an ETF depot. See [Asset classes](#asset-classes). |
| Broker | Chosen from your broker list (*Manage brokers* opens it). |
| Savings plan (€ per month) | Pre-filled as contribution when you record a month. |
| Already invested (€) / As of year | Capital invested before your first recorded month (cost basis), so the return of an existing position is right. Leave empty for a new holding. |
| Active | Inactive holdings are not counted in totals and not shown in the monthly entry. |

In the table you can **Archive** a holding you sold (it keeps its history and is hidden unless *Show sold/inactive* is on), **Activate** it again, edit or delete it. Deleting removes all its monthly values.

A holding without any recorded value yet shows "No value yet" and is not counted. A holding without a value for the latest month is counted with its latest earlier value and marked "as of".

**Transactions**: if a holding has imported orders, the *Transactions* link in the action column opens its transactions (date, type, shares, price, amount, order number). Single transactions can be deleted there.

## Brokers

Open *Manage brokers* on the Holdings tab or in the holding form. A broker has a name and optionally a **linked account**. When you record a month, the linked account's balance for that month is set to the total of the broker's holdings. Net Worth always uses the holdings' values, also for earlier years, so the brokerage account and the Holdings tab agree. A balance stored on the account itself only counts for years in which none of the broker's holdings has a value.

A broker that is still used by holdings cannot be deleted.

## Recording a month

![Record month](images/record-month.png)

Click **+ Record month** at the start of each month:

1. Choose year and month (defaults to the current month).
2. **Copy previous month + savings plans** fills each holding with last month's value and the savings plan as contribution.
   A month without values is filled the same way when you open it. Holdings with a savings plan show a *Savings plan* badge with the amount, and a contribution that equals the plan is framed in the accent colour. Overwrite it when the plan did not run or you bought more; the frame disappears.
3. Enter the new value of each holding from your banking app. The *Monthly change* column shows the price change (value change minus contribution) live.
4. **Save**. Accounts linked to a broker are set to the total of that broker's holdings.

Account balances are entered in the Net Worth table, see [Net Worth](#net-worth-accounts-and-assets).

You can record the same month again at any time to correct it.

### Recording part of a month (e.g. a sale)

Only holdings ticked in the first column are saved; unticked holdings keep what is stored for that month. To record a sale before the month is over:

1. Open **+ Record month**, untick the box in the table header, then tick only the sold holding.
2. Enter **0** as the new value and the sale proceeds as a **negative contribution** (e.g. `-5100`). The *Monthly change* column then shows the price change up to the sale. The sale closes the position: invested capital drops to 0, and *Monthly Data* shows the **realised gain** (proceeds minus invested capital) and its return.
3. Keep *Archive holdings saved with value 0 as sold* ticked, so the holding leaves the active holdings and later entries.
4. **Save**. At the end of the month, open **+ Record month** again: it reopens the partly entered month, and you fill in the remaining holdings.

Until the month is complete, the Monthly Data total counts holdings without a value yet with their latest earlier value.

## Monthly Data

![Monthly data](images/monthly.png)

Pick a year to see the total holdings value per month, a chart per holding and a table per holding with value, contribution, invested capital, total return and monthly price change.

## Distributions

The *Distributions* tab (German: *Ausschüttungen*) collects dividends, fund distributions and interest.

![Distributions](images/distributions.png)

**Book** one with *+ Booking*: kind (dividend, fund distribution, interest), holding or account, date, gross amount, optionally the tax the bank withheld, and a note. Picking an account suggests *Interest*, a stock *Dividend*, a fund *Fund distribution*. Dividend rows from an imported broker CSV appear automatically, marked *Import*; change or delete those in the holding's transactions.

**Interest of savings accounts and fixed deposits** (*Tagesgeld*, *Festgeld*): book each payout as *Interest* on the account, with the date it was credited. Rates of savings accounts change often, so the app does not work with a fixed rate: what counts is the amount the bank actually paid. A fixed deposit that pays at maturity gets one booking at maturity (that is also the year it is taxed). The interest then shows up on the [Taxes](#taxes) tab and counts against the exemption order of the account's bank.

The tab shows, for the chosen year: the total with dividends and interest, the previous year, the average per month (gross and net) and how many percentage points the distributions of holdings added to the year's return; a chart per year and per month; all bookings of the year; and per current holding the **total return including distributions**: (price gain + all distributions received) ÷ invested capital.

Distributions count as return and are not deposits. If you reinvest the money, record the purchase as a contribution as usual. Accumulating funds reinvest internally and have no distributions.

## Taxes

The *Taxes* tab (German: *Steuern*) estimates the German tax on capital income per year, for one person with 25 % flat tax plus solidarity surcharge (26.375 %) and without church tax. It is an estimate, not tax advice.

![Taxes](images/taxes.png)

- **Taxable income** of a year: interest, dividends, fund distributions, gains and losses of sales recorded in the app (value 0 with the proceeds as negative contribution, see [Recording part of a month](#recording-part-of-a-month-eg-a-sale)) and the Vorabpauschale of the previous year. Funds get their partial exemption (*Teilfreistellung*) from the holding's tax type. Losses from selling stocks only offset gains from selling stocks; other losses offset everything. Losses left over are carried forward.
- **Saver's allowance** (*Sparerpauschbetrag*): 801 € until 2022, 1,000 € since 2023 (twice that when your exemption orders of the year add up to more, as for a couple).
- **Exemption orders** per bank: the card shows what each order covers and hints when one bank is used up while another still has room. Each income is matched to an order by bank name:
  - a holding: the name of its broker;
  - an account: the name of the broker linked to it, if any. Otherwise the account name: it matches an order whose bank name it contains (upper/lower case does not matter). Example: the accounts *Tagesgeld Musterbank* and *Festgeld Musterbank* both count against the order *Musterbank*.

  Accounts have no separate bank field, so name accounts after their bank. A broker can be linked to only one account (meant for the depot's cash account); for further accounts at the same bank the name is what counts. Income that matches no order is shown as *not assigned* at the bottom of the card; it still counts against the saver's allowance.
- **Vorabpauschale** per fund and year: value on 1 January × Basiszins × 0.7 (purchases during the year count pro rata per month), capped at the year's value increase plus distributions, minus the distributions. The amount for a year is charged at the start of the next year and is income of that next year; the running year is shown as a forecast. A Vorabpauschale already taxed is deducted from the gain when the fund is sold.
- **Basiszins**: the app knows the values from 2018 to 2026. *Basiszins* lets you add a new year (published by the Federal Ministry of Finance each January) or override a value.

Realised gains come from the app's sale model (proceeds − invested capital). Banks compute them per share (first in, first out), so they can differ slightly.

## Performance

The *Performance* tab (German: *Rendite*) compares returns over the years, independent of how much you deposited:

- **TTWROR** (true time-weighted rate of return): monthly returns chained together. Every month counts the same, so deposits and withdrawals do not change it. Use it to compare years, holdings or an index.
- **IRR** (internal rate of return, German *IZF*): the interest rate your money earned, taking into account when you deposited it.
- **Simple return**: gain ÷ capital invested, for comparison.

It shows both for the whole period (total and per year), per calendar year, cumulated, and per holding since its first value. Everything is computed from data already in the app: monthly values, contributions and distributions. Deposits count from the middle of the month, sales at its end, and the first purchase of a holding from the start of its month. Years and holdings with less than 12 months are not annualised.

![Performance](images/performance.png)

## Tax exemption orders

The *Tax exemption order* card on Net Worth shows how your *Freistellungsauftrag* (tax-free allowance, €1,000 per person) is distributed across banks. Click *Edit* to add, change or remove banks. The total turns red when it exceeds €1,000. (A couple filing jointly has €2,000; the app currently checks against the single-person limit.)

## Broker CSV import (ING, UmweltBank)

Import your executed orders so each holding knows its share count and order history. The file is read **in your browser only**; only the encrypted result is saved on the server.

Supported exports:

| Bank | Where to get the file | Matched by |
|---|---|---|
| ING | Depot → *Ordermanager* → *Ausgeführte Orders* → export as CSV | ISIN |
| UmweltBank | Depot → *Depotumsätze* (Depotumsatzanzeige) → export as CSV | WKN |

Steps:

1. *Data & Profile → Broker CSV import → Choose CSV file*.
2. The preview shows the detected format, the number of orders, and per security the new orders and net shares. Rows that are not executed orders are skipped.
3. Choose the **broker**. If it does not exist yet, it is created.
4. For each security choose the **holding** to add the orders to, or *+ New holding*. Securities are matched to existing holdings by ISIN/WKN automatically.
5. Optional: **Set monthly contributions from these orders** replaces the contribution of every month that has imported orders with the sum of its orders (buys minus sells). Monthly values stay unchanged.
6. **Import**.

Importing the same file again is safe: orders that are already there are recognised and skipped.

> Never share or commit your real exports. They contain your account and order data.

## ETF analysis

The *ETF analysis* tab (German: *ETF-Analyse*) shows what your ETFs and funds hold: your share per **country**, **sector** and **company**, and how much the funds **overlap**. Holdings of type *ETF* and *Fund* with a value in the latest recorded month are included, valued with that value (the same as in the *Holdings* tab). Holdings of type *Stock* are added to the company list directly; *Other* is left out.

### Importing holdings data

There is no free source for the holdings of every fund, so you import them per fund:

1. On the fund's page at the issuer, download the holdings list. It is usually called *Holdings*, *Positionen*, *Bestandteile* or *Zusammensetzung*, as CSV or Excel (.xlsx). Old .xls files must be saved as .xlsx or CSV first.
2. In the *ETF analysis* tab, click **Import** next to the fund and choose the file. You can also paste a table copied from Excel.
3. Check the detected **header row** and **columns** (name, ISIN, weight, country, sector, asset class, ticker) and the **as-of date**. The preview and the summary show what will be saved. A warning appears when the weights do not add up to about 100 %, e.g. when the file holds only the top 10.
4. **Save**.

Notes:

- Only a country or sector split available (for example in the factsheet PDF)? Paste it as lines of name and percent, e.g. `United States 62.4 %`. Without a name or ISIN column the table is stored as a split: it counts in the country and sector charts, not in the company list or the overlap. A country split and a sector split can be pasted one after the other; a holdings list replaces both.
- Swap-based (synthetic) ETFs hold a substitute basket and get the index return through a swap, so their holdings list does not show the index (e.g. the Amundi Nasdaq-100 Swap ETF lists stocks that are not in the Nasdaq-100 and misses Microsoft). Import the **index composition** instead, for example the holdings list of a physically replicating ETF on the same index. The import warns when a file looks like a swap ETF ("Replikationsmethode: Synthetic" or "Swap" in the fund or file name).
- Rows of cash and derivatives (by asset class or sector) are left out. Weights given as fractions (0.048) are turned into percent.
- Countries and sectors are recognised in English, German and other languages and shown in your language; sectors follow GICS (industry groups such as *Investitionsgüter* or *Software & Services* count towards their sector).
- Some files have no country or sector column (e.g. UBS). Such companies get their country and sector from another fund that holds them; a country no file gives comes from the ISIN prefix, marked *(ISIN)* in the company list (the country of issue, usually but not always the home country). The fund list says when a file lacks these columns, and the charts name the funds behind *Not specified*. To close the gap, paste the fund's country or sector split from the factsheet: it takes precedence for that fund.
- The file is read in your browser only. The result is saved in your encrypted portfolio and is part of the JSON export. Data is stored per ISIN, so a fund held at two brokers shares it.
- Issuers update their holdings daily to monthly. Import again from time to time; the *Oldest data* tile shows the oldest as-of date.

### Reading the results

![ETF analysis: countries, sectors and companies](images/etf-analysis.png)

- **Data coverage**: share of the funds' value that has holdings data.
- **Countries / Sectors**: share of the total value of funds and stocks. *Funds without data* is the value of funds with nothing imported; *Cash, derivatives, not in the file* is the part of a fund's value that the imported weights do not cover; *Not specified* are rows without a country or sector.
- **EU total**: highlighted row below the countries with the sum of the 27 EU member states (not the UK, Switzerland or Norway), plus rows a file labels *European Union* (e.g. euro cash). It sums countries already in the list, so it is not an extra share.
- **Companies**: your exposure to each company, summed over all funds and direct shares, with the funds it comes from. Companies are matched by ISIN; files without ISINs (e.g. iShares in German) are matched by name. *Matched by ISIN* shows how much of the exposure was identified by ISIN.
- **Overlap across all funds**: how much of the money in funds with a holdings list sits in companies that two or more of them hold, split by the number of funds holding a company. Per fund: the part shared with at least one other fund versus the part only this fund holds, the number of shared companies and the fund it overlaps with most. In the company list, *Only companies in several funds* shows just those.
- **Overlap**: for two funds, the sum of the smaller weight of each company both hold. 0 % means no common companies; a world ETF and a tech ETF often share a large part. Click a cell to list the shared companies.

## Data & Profile

The *Data & Profile* button in the header opens:

- **Import / export**
  - *JSON export* downloads your whole portfolio (accounts, holdings, monthly values, transactions, brokers, tax exemption orders) as `wealth-deck-<username>.json`. This file is **not encrypted**. Keep it safe.
  - *JSON import* **replaces** your whole portfolio with the content of such a file.
  - *Load sample data* replaces your portfolio with the sample portfolio.
- **Broker CSV import**: see above.
- **Change password** (password accounts only). Other devices are logged out.
- **Two-factor login (TOTP)** (password accounts only): asks for a code from an authenticator app (Aegis, 2FAS, Google Authenticator, 1Password, …) after the password. See [Two-factor login](#two-factor-login).
- **Login & sessions**: *Log out on all devices*, e.g. after using a shared computer or losing a device. A login is valid for 7 days.
- **Link PocketID login** (when single sign-on is configured): lets you sign in to this account with the provider. See [oidc.md](oidc.md).
- **Delete data or account**
  - *Delete all my data* deletes your whole portfolio; your login stays and you start with an empty portfolio.
  - *Delete my account* deletes your account, all data and linked single sign-on logins, and logs you out.
  - Both are permanent. You confirm by typing your username and, for password accounts, your password. Export a JSON backup first if you might need the data again.
  - The only admin cannot delete their own account; create another admin first.

### Two-factor login

Optional, per user, for logins with username and password. Signing in through single sign-on (PocketID) is not affected; set up a second factor at the provider for that.

1. *Data & Profile* → *Two-factor login (TOTP)*: enter your current password and choose *Set up*.
2. Scan the QR code with your authenticator app, or type the key shown below it (time-based, 6 digits, 30 seconds).
3. Enter the 6-digit code from the app and choose *Turn on*. Your other devices are logged out.
4. You get **10 recovery codes**. Each works once in place of an app code, e.g. when your phone is lost. They are shown only this once: download them or write them down and keep them apart from your phone.

From then on the login asks for the code after the password. A code works only once; a recovery code is used up when you sign in with it.

With two-factor login on, the same box shows how many recovery codes are left and offers:
- *New recovery codes*: the old ones stop working.
- *Turn off*.

Both need your current password and a code from the app (or a recovery code).

Lost both the phone and the recovery codes? An admin can switch off two-factor login for your account in the admin panel; you can then log in with your password and set it up again.

## Admin panel

Admins see an **Admin** tab:

- **Allow self-registration**: whether the *Register* tab is shown on the login screen.
- **Users**: ID, username, name, email, role, login method (password and/or single sign-on, `2FA` when two-factor login is on) and creation date.
- **Reset 2FA**: switches off two-factor login of another user who lost both their phone and recovery codes. Only do this after checking that the request really comes from that person. Your own you turn off in *Data & Profile*.
- **Create new user**: username, display name, email, password and role. With password login turned off (`LOCAL_LOGIN=false`), only an email is needed; the person then signs in with the provider using that email.
- **Delete** a user. This deletes their portfolio too and cannot be undone. You cannot delete yourself here.

Admins cannot see other users' portfolios. See [security.md](security.md#who-can-read-the-data).

## Charts

- Click a legend entry to hide or show that series; the choice is remembered in the browser.
- The annual growth chart separates years visually.
- The theme toggle (☾/☀) in the header switches between dark and light mode.

## Arranging tiles

On the Net Worth, Holdings, ETF analysis and Monthly Data tabs you can arrange the tiles (key figures, charts and tables) yourself. Click the layout button (grid icon) next to the tabs to edit the layout of the current tab:

- **Move:** drag a tile onto another one. It is placed before or after that tile; the tiles fill the page row by row.
- **Resize:** drag the corner at the bottom right. Widths snap to a grid of 12 columns, heights to steps of 40 px. Double-click the corner to make the tile as high as its content again. Content that does not fit scrolls inside the tile.
- **Hide:** click ✕ on a tile. Hidden tiles are listed in the bar at the top and come back with a click.
- **Keyboard:** focus a tile with Tab, then arrow keys move it, Shift+arrow keys resize it, Delete hides it and Escape ends editing.
- **Reset layout** puts the tab back to the default layout and shows all hidden tiles.

Every change is saved at once, per tab and per user, with your encrypted portfolio data, so it applies on all your devices and is part of the JSON export. Tiles added by an update appear at their default place.

Editing is only available on wide screens. On tablets narrow tiles are shown two per row and the others on a full row; on phones all tiles are shown in a single column in the order of your layout, with automatic height.
