-- Replace the provisional OAuth tables with the schema used by the installed
-- @better-auth/oauth-provider and @better-auth/mcp packages.
DROP TABLE IF EXISTS oauthApplication;
DROP TABLE IF EXISTS oauthAccessToken;
DROP TABLE IF EXISTS oauthConsent;

ALTER TABLE jwks ADD COLUMN expiresAt INTEGER;
ALTER TABLE jwks ADD COLUMN alg TEXT;
ALTER TABLE jwks ADD COLUMN crv TEXT;

CREATE TABLE IF NOT EXISTS oauthClient (
  id TEXT PRIMARY KEY,
  clientId TEXT NOT NULL UNIQUE,
  clientSecret TEXT,
  clientDiscoveryId TEXT,
  disabled INTEGER DEFAULT 0,
  skipConsent INTEGER,
  enableEndSession INTEGER,
  subjectType TEXT,
  scopes TEXT,
  clientCredentialsScopes TEXT,
  userId TEXT,
  createdAt INTEGER,
  updatedAt INTEGER,
  name TEXT,
  uri TEXT,
  icon TEXT,
  contacts TEXT,
  tos TEXT,
  policy TEXT,
  softwareId TEXT,
  softwareVersion TEXT,
  softwareStatement TEXT,
  redirectUris TEXT NOT NULL,
  postLogoutRedirectUris TEXT,
  backchannelLogoutUri TEXT,
  backchannelLogoutSessionRequired INTEGER,
  tokenEndpointAuthMethod TEXT,
  applicationType TEXT,
  jwks TEXT,
  jwksUri TEXT,
  grantTypes TEXT,
  responseTypes TEXT,
  requirePKCE INTEGER,
  dpopBoundAccessTokens INTEGER DEFAULT 0,
  referenceId TEXT,
  metadata TEXT,
  FOREIGN KEY (userId) REFERENCES user(id)
);

CREATE TABLE IF NOT EXISTS oauthResource (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  accessTokenTtl INTEGER,
  refreshTokenTtl INTEGER,
  signingAlgorithm TEXT,
  signingKeyId TEXT,
  allowedScopes TEXT,
  customClaims TEXT,
  dpopBoundAccessTokensRequired INTEGER DEFAULT 0,
  disabled INTEGER DEFAULT 0,
  createdAt INTEGER,
  updatedAt INTEGER,
  policyVersion INTEGER DEFAULT 1,
  metadata TEXT
);

CREATE TABLE IF NOT EXISTS oauthClientResource (
  clientId TEXT NOT NULL,
  resourceId TEXT NOT NULL,
  metadata TEXT,
  createdAt INTEGER,
  PRIMARY KEY (clientId, resourceId),
  FOREIGN KEY (clientId) REFERENCES oauthClient(id) ON DELETE CASCADE,
  FOREIGN KEY (resourceId) REFERENCES oauthResource(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS oauthRefreshToken (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  clientId TEXT NOT NULL,
  sessionId TEXT,
  userId TEXT NOT NULL,
  referenceId TEXT,
  authorizationCodeId TEXT,
  resources TEXT,
  requestedUserInfoClaims TEXT,
  expiresAt INTEGER NOT NULL,
  createdAt INTEGER NOT NULL,
  revoked INTEGER,
  rotatedAt INTEGER,
  rotationReplayResponse TEXT,
  rotationReplayExpiresAt INTEGER,
  authTime INTEGER,
  confirmation TEXT,
  scopes TEXT NOT NULL,
  FOREIGN KEY (clientId) REFERENCES oauthClient(id),
  FOREIGN KEY (sessionId) REFERENCES session(id) ON DELETE SET NULL,
  FOREIGN KEY (userId) REFERENCES user(id)
);

CREATE TABLE IF NOT EXISTS oauthAccessToken (
  id TEXT PRIMARY KEY,
  token TEXT UNIQUE,
  accessToken TEXT,
  clientId TEXT NOT NULL,
  sessionId TEXT,
  userId TEXT,
  referenceId TEXT,
  authorizationCodeId TEXT,
  resources TEXT,
  requestedUserInfoClaims TEXT,
  refreshId TEXT,
  expiresAt INTEGER NOT NULL,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER,
  revoked INTEGER,
  confirmation TEXT,
  scopes TEXT NOT NULL,
  FOREIGN KEY (clientId) REFERENCES oauthClient(id),
  FOREIGN KEY (sessionId) REFERENCES session(id) ON DELETE SET NULL,
  FOREIGN KEY (userId) REFERENCES user(id),
  FOREIGN KEY (refreshId) REFERENCES oauthRefreshToken(id)
);

CREATE TABLE IF NOT EXISTS oauthConsent (
  id TEXT PRIMARY KEY,
  clientId TEXT NOT NULL,
  userId TEXT,
  referenceId TEXT,
  resources TEXT,
  requestedUserInfoClaims TEXT,
  scopes TEXT NOT NULL,
  consentedAt INTEGER,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  FOREIGN KEY (clientId) REFERENCES oauthClient(id),
  FOREIGN KEY (userId) REFERENCES user(id)
);

CREATE TABLE IF NOT EXISTS oauthClientAssertion (
  id TEXT PRIMARY KEY,
  expiresAt INTEGER NOT NULL
);
