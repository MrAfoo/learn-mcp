-- The oauth-provider plugin declares clientId, resourceId, metadata and
-- createdAt. Better Auth adds the standard string id primary key to plugin
-- tables; SQLite cannot add that primary key in place, so recreate this new,
-- empty join table with the complete schema.
DROP TABLE IF EXISTS oauthClientResource;

CREATE TABLE oauthClientResource (
  id TEXT PRIMARY KEY NOT NULL,
  clientId TEXT NOT NULL,
  resourceId TEXT NOT NULL,
  metadata TEXT,
  createdAt INTEGER,
  FOREIGN KEY (clientId) REFERENCES oauthClient(id) ON DELETE CASCADE,
  FOREIGN KEY (resourceId) REFERENCES oauthResource(id) ON DELETE CASCADE
);

CREATE INDEX oauthClientResource_clientId_idx ON oauthClientResource(clientId);
CREATE INDEX oauthClientResource_resourceId_idx ON oauthClientResource(resourceId);
CREATE UNIQUE INDEX oauthClientResource_clientId_resourceId_unique ON oauthClientResource(clientId, resourceId);
