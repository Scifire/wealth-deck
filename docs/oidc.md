# Single sign-on with PocketID (or any OIDC provider)

Wealth Deck can log users in through an OpenID Connect provider such as [PocketID](https://pocket-id.org), Authelia, Authentik or Keycloak. Everything is configured with environment variables. One provider can be active at a time. Password login keeps working unless you switch it off.

## 1. Create the client in PocketID

In PocketID, open **OIDC Clients → Add OIDC Client**:

| Field | Value |
|---|---|
| Name | `Wealth Deck` |
| Callback URLs | `https://wealth.example.com/api/auth/oidc/callback` (your domain) |
| Public client | Either works. A public client uses PKCE only and needs no secret. |
| PKCE | On (Wealth Deck always sends PKCE) |
| Allowed user groups | Recommended: only the group of people who may use Wealth Deck |

Copy the **Client ID** (and the **Client secret** if it is not a public client).

## 2. Configure Wealth Deck

Add to your `.env` (and pass the variables to the container, see the Compose examples):

```dotenv
DOMAIN=wealth.example.com
OIDC_ISSUER_URL=https://id.example.com
OIDC_CLIENT_ID=<client id from PocketID>
OIDC_CLIENT_SECRET=<client secret, empty for a public client>
# Optional:
# OIDC_SCOPES=openid profile email groups
# OIDC_ADMIN_GROUP=wealth-admins
# OIDC_AUTO_REGISTER=true
# OIDC_PROVIDER_NAME=PocketID
# LOCAL_LOGIN=true
```

| Variable | Default | Description |
|---|---|---|
| `OIDC_ISSUER_URL` | none | URL of the provider. OIDC is on when this is set. Endpoints are read from `/.well-known/openid-configuration`. |
| `OIDC_CLIENT_ID` | none | Required when OIDC is on |
| `OIDC_CLIENT_SECRET` | none | Leave empty for a public client |
| `OIDC_REDIRECT_URI` | `https://${DOMAIN}/api/auth/oidc/callback` | Must match the callback URL in the provider exactly |
| `OIDC_SCOPES` | `openid profile email` | Add `groups` when you use `OIDC_ADMIN_GROUP` |
| `OIDC_PROVIDER_NAME` | `PocketID` | Text of the login button ("Sign in with …") |
| `OIDC_AUTO_REGISTER` | `true` | Create an account on the first login of an unknown person. With `false`, only accounts an admin created (or linked by email) can log in. |
| `OIDC_ADMIN_GROUP` | none | Members of this provider group become admins, others become users. Checked on every login. The last admin is never demoted. |
| `OIDC_LINK_BY_EMAIL` | `passwordless` | Which existing accounts a login may be linked to by verified email: `passwordless`, `all` or `off` (see below) |
| `LOCAL_LOGIN` | `true` | `false` turns off password login, registration and password change |

All variables are also listed in the [configuration reference](configuration.md#single-sign-on-openid-connect).

### Admins through a PocketID group (optional)

1. In PocketID, create a user group, e.g. `wealth-admins`, and add the people who should be admins.
2. Set `OIDC_ADMIN_GROUP=wealth-admins` and add `groups` to `OIDC_SCOPES` (`openid profile email groups`).
3. Restart Wealth Deck. Roles are updated on every login: members of the group become admins, everyone else becomes a user (the last admin is never demoted).

The login page then shows a **Sign in with PocketID** button. Logging out of Wealth Deck ends only the Wealth Deck session, not the PocketID session.

## How logins are matched to accounts

1. A provider account that has logged in before (same issuer and subject) always maps to the same Wealth Deck account.
2. Otherwise, if the provider sends a **verified** email that belongs to an existing Wealth Deck account **without a password** (an account an admin created for PocketID), that account is linked. Accounts with a password are not linked by email, because anyone who can set that email at the provider would take the account over. `OIDC_LINK_BY_EMAIL` changes this: `passwordless` (default), `all` (also accounts with a password, including admins; only use it if users cannot change their email at the provider) or `off`.
   To move an account with a password (for example the initial `admin`) to PocketID, sign in with the password and use **Link PocketID login** under "Data, import & profile". You confirm it at PocketID once.
3. Otherwise a new account is created (if `OIDC_AUTO_REGISTER` is on). The username comes from `preferred_username`. If it is taken, a suffix such as `-2` is added.

Without `OIDC_ADMIN_GROUP`, roles are managed in the admin panel. The very first account ever created becomes admin.

## Switching off password login safely

1. Keep `LOCAL_LOGIN=true` and set up OIDC as above.
2. Sign in to your admin account with its password and use **Link PocketID login** under "Data, import & profile". The admin panel then shows "Password · PocketID" in the Login column for that account. Do this for every account with a password; at startup the app warns about accounts that would be locked out.
3. Set `LOCAL_LOGIN=false` and restart.

Wealth Deck refuses to start with `LOCAL_LOGIN=false` when OIDC is not configured, so you cannot lock yourself out by accident. On a fresh install with `LOCAL_LOGIN=false`, no password admin is created. The first OIDC login becomes admin instead (or every member of `OIDC_ADMIN_GROUP`, if set).

With local login off, admins create accounts with an email address only. The person then signs in with PocketID using that email.

## Login and encrypted data

Login only decides *who* you are. Portfolio data is encrypted at rest with a per-user key that the server unlocks after any successful login, so changing the login method, linking an account to PocketID or switching off local login keeps the data available. See [`security.md`](security.md).

## Troubleshooting

- The app logs `OIDC discovery failed …` at start: the issuer URL is not reachable from the container. Wealth Deck keeps running and retries on the next login click.
- The provider shows "invalid redirect URI": the callback URL in PocketID must equal `OIDC_REDIRECT_URI` (or `https://${DOMAIN}/api/auth/oidc/callback`) exactly. Make sure `DOMAIN` is passed into the container, not only used for the Traefik labels.
- "There is no account for this login": `OIDC_AUTO_REGISTER=false` and no account with that email exists. Create it in the admin panel.
