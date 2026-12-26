-- Snapshot existing rows before rebuilding. The client table is currently empty,
-- but retaining any valid dependent data makes the migration safe to reapply to
-- a database that already accepted OAuth records.
CREATE TABLE oauthClient_backup AS SELECT * FROM oauthClient;
CREATE TABLE oauthClientResource_backup AS SELECT * FROM oauthClientResource;
CREATE TABLE oauthRefreshToken_backup AS SELECT * FROM oauthRefreshToken;
CREATE TABLE oauthAccessToken_backup AS SELECT * FROM oauthAccessToken;
CREATE TABLE oauthConsent_backup AS SELECT * FROM oauthConsent;
CREATE TABLE oauthClientAssertion_backup AS SELECT * FROM oauthClientAssertion;
-- Rebuild the OAuth tables against the key values used by @better-auth/oauth-provider.
-- oauthClient is empty at this migration point; the dependent tables are recreated
-- so their client and resource links target the provider's public identifiers.
DROP TABLE IF EXISTS oauthAccessToken;
DROP TABLE IF EXISTS oauthConsent;
DROP TABLE IF EXISTS oauthRefreshToken;
DROP TABLE IF EXISTS oauthClientResource;
DROP TABLE IF EXISTS oauthClientAssertion;
DROP TABLE IF EXISTS oauthClient;

CREATE TABLE oauthClient (
  id TEXT PRIMARY KEY NOT NULL,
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
  FOREIGN KEY (userId) REFERENCES user(id) ON DELETE SET NULL
);
CREATE INDEX oauthClient_userId_idx ON oauthClient(userId);

CREATE TABLE oauthClientResource (
  id TEXT PRIMARY KEY NOT NULL,
  clientId TEXT NOT NULL,
  resourceId TEXT NOT NULL,
  metadata TEXT,
  createdAt INTEGER,
  FOREIGN KEY (clientId) REFERENCES oauthClient(clientId) ON DELETE CASCADE,
  FOREIGN KEY (resourceId) REFERENCES oauthResource(identifier) ON DELETE CASCADE
);
CREATE INDEX oauthClientResource_clientId_idx ON oauthClientResource(clientId);
CREATE INDEX oauthClientResource_resourceId_idx ON oauthClientResource(resourceId);
CREATE UNIQUE INDEX oauthClientResource_clientId_resourceId_unique ON oauthClientResource(clientId, resourceId);

CREATE TABLE oauthRefreshToken (
  id TEXT PRIMARY KEY NOT NULL,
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
  FOREIGN KEY (clientId) REFERENCES oauthClient(clientId),
  FOREIGN KEY (sessionId) REFERENCES session(id) ON DELETE SET NULL,
  FOREIGN KEY (userId) REFERENCES user(id)
);
CREATE INDEX oauthRefreshToken_clientId_idx ON oauthRefreshToken(clientId);
CREATE INDEX oauthRefreshToken_sessionId_idx ON oauthRefreshToken(sessionId);
CREATE INDEX oauthRefreshToken_userId_idx ON oauthRefreshToken(userId);
CREATE INDEX oauthRefreshToken_authorizationCodeId_idx ON oauthRefreshToken(authorizationCodeId);

CREATE TABLE oauthAccessToken (
  id TEXT PRIMARY KEY NOT NULL,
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
  FOREIGN KEY (clientId) REFERENCES oauthClient(clientId),
  FOREIGN KEY (sessionId) REFERENCES session(id) ON DELETE SET NULL,
  FOREIGN KEY (userId) REFERENCES user(id) ON DELETE SET NULL,
  FOREIGN KEY (refreshId) REFERENCES oauthRefreshToken(id) ON DELETE SET NULL
);
CREATE INDEX oauthAccessToken_clientId_idx ON oauthAccessToken(clientId);
CREATE INDEX oauthAccessToken_sessionId_idx ON oauthAccessToken(sessionId);
CREATE INDEX oauthAccessToken_userId_idx ON oauthAccessToken(userId);
CREATE INDEX oauthAccessToken_authorizationCodeId_idx ON oauthAccessToken(authorizationCodeId);
CREATE INDEX oauthAccessToken_refreshId_idx ON oauthAccessToken(refreshId);

CREATE TABLE oauthConsent (
  id TEXT PRIMARY KEY NOT NULL,
  clientId TEXT NOT NULL,
  userId TEXT,
  referenceId TEXT,
  resources TEXT,
  requestedUserInfoClaims TEXT,
  scopes TEXT NOT NULL,
  consentedAt INTEGER,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  FOREIGN KEY (clientId) REFERENCES oauthClient(clientId),
  FOREIGN KEY (userId) REFERENCES user(id) ON DELETE SET NULL
);
CREATE INDEX oauthConsent_clientId_idx ON oauthConsent(clientId);
CREATE INDEX oauthConsent_userId_idx ON oauthConsent(userId);

CREATE TABLE oauthClientAssertion (
  id TEXT PRIMARY KEY NOT NULL,
  expiresAt INTEGER NOT NULL
);

INSERT INTO oauthClient (
  id, clientId, clientSecret, clientDiscoveryId, disabled, skipConsent, enableEndSession,
  subjectType, scopes, clientCredentialsScopes, userId, createdAt, updatedAt, name, uri,
  icon, contacts, tos, policy, softwareId, softwareVersion, softwareStatement, redirectUris,
  postLogoutRedirectUris, backchannelLogoutUri, backchannelLogoutSessionRequired,
  tokenEndpointAuthMethod, applicationType, jwks, jwksUri, grantTypes, responseTypes,
  requirePKCE, dpopBoundAccessTokens, referenceId, metadata
)
SELECT
  id, clientId, clientSecret, clientDiscoveryId, disabled, skipConsent, enableEndSession,
  subjectType, scopes, clientCredentialsScopes, userId, createdAt, updatedAt, name, uri,
  icon, contacts, tos, policy, softwareId, softwareVersion, softwareStatement, redirectUris,
  postLogoutRedirectUris, backchannelLogoutUri, backchannelLogoutSessionRequired,
  tokenEndpointAuthMethod, applicationType, jwks, jwksUri, grantTypes, responseTypes,
  requirePKCE, dpopBoundAccessTokens, referenceId, metadata
FROM oauthClient_backup;

INSERT INTO oauthClientResource (id, clientId, resourceId, metadata, createdAt)
SELECT old.id, client.clientId, resource.identifier, old.metadata, old.createdAt
FROM oauthClientResource_backup AS old
JOIN oauthClient AS client ON client.id = old.clientId OR client.clientId = old.clientId
JOIN oauthResource AS resource ON resource.id = old.resourceId OR resource.identifier = old.resourceId;

INSERT INTO oauthRefreshToken (
  id, token, clientId, sessionId, userId, referenceId, authorizationCodeId, resources,
  requestedUserInfoClaims, expiresAt, createdAt, revoked, rotatedAt, rotationReplayResponse,
  rotationReplayExpiresAt, authTime, confirmation, scopes
)
SELECT old.id, old.token, client.clientId, old.sessionId, old.userId, old.referenceId,
  old.authorizationCodeId, old.resources, old.requestedUserInfoClaims, old.expiresAt,
  old.createdAt, old.revoked, old.rotatedAt, old.rotationReplayResponse,
  old.rotationReplayExpiresAt, old.authTime, old.confirmation, old.scopes
FROM oauthRefreshToken_backup AS old
JOIN oauthClient AS client ON client.id = old.clientId OR client.clientId = old.clientId;

INSERT INTO oauthAccessToken (
  id, token, accessToken, clientId, sessionId, userId, referenceId, authorizationCodeId,
  resources, requestedUserInfoClaims, refreshId, expiresAt, createdAt, updatedAt, revoked,
  confirmation, scopes
)
SELECT old.id, old.token, old.accessToken, client.clientId, old.sessionId, old.userId,
  old.referenceId, old.authorizationCodeId, old.resources, old.requestedUserInfoClaims,
  old.refreshId, old.expiresAt, old.createdAt, old.updatedAt, old.revoked, old.confirmation,
  old.scopes
FROM oauthAccessToken_backup AS old
JOIN oauthClient AS client ON client.id = old.clientId OR client.clientId = old.clientId;

INSERT INTO oauthConsent (
  id, clientId, userId, referenceId, resources, requestedUserInfoClaims, scopes,
  consentedAt, createdAt, updatedAt
)
SELECT old.id, client.clientId, old.userId, old.referenceId, old.resources,
  old.requestedUserInfoClaims, old.scopes, old.consentedAt, old.createdAt, old.updatedAt
FROM oauthConsent_backup AS old
JOIN oauthClient AS client ON client.id = old.clientId OR client.clientId = old.clientId;

INSERT INTO oauthClientAssertion (id, expiresAt)
SELECT id, expiresAt FROM oauthClientAssertion_backup;

DROP TABLE oauthClient_backup;
DROP TABLE oauthClientResource_backup;
DROP TABLE oauthRefreshToken_backup;
DROP TABLE oauthAccessToken_backup;
DROP TABLE oauthConsent_backup;
DROP TABLE oauthClientAssertion_backup;
