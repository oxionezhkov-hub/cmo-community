CREATE TABLE IF NOT EXISTS crm_admin_password (
 id INTEGER PRIMARY KEY CHECK(id=1),
 salt TEXT NOT NULL,
 verifier TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS crm_login_limits (
 bucket TEXT PRIMARY KEY,
 attempts INTEGER NOT NULL,
 expires INTEGER NOT NULL
);
