import { describe, it } from 'vitest';
import { schemaAsserts, without } from '../../test-utils.js';
import { authMeResponseSchema, updateProfileRequestSchema } from './auth.js';

// The user's own number format (contract 1.43.0).

const user = {
  id: 1,
  username: 'admin',
  role: 'admin',
  canCreateApiKeys: true,
  twoFactorEnabled: false,
  numberLocale: null,
};

describe('GET /auth/me response', () => {
  const response = schemaAsserts(authMeResponseSchema);

  it('carries the chosen number format, or null for the server default', () => {
    response.accepts({ mode: 'local', user });
    response.accepts({ mode: 'login', user: { ...user, numberLocale: 'de-DE' } });
    response.accepts({ mode: 'login', user: null });
  });

  it('rejects an unknown number format', () => {
    response.rejects({ mode: 'login', user: { ...user, numberLocale: 'xx' } });
  });

  it('requires numberLocale on the user', () => {
    response.rejects({ mode: 'local', user: without(user, 'numberLocale') });
  });
});

describe('PATCH /auth/me body', () => {
  const body = schemaAsserts(updateProfileRequestSchema);

  it('sets a number format or clears it with null', () => {
    body.accepts({ numberLocale: 'nb-NO' });
    body.accepts({ numberLocale: null });
  });

  it.each([{}, { numberLocale: 'xx' }, { numberLocale: 'nb-NO', username: 'x' }])(
    'rejects %j',
    (input) => {
      body.rejects(input);
    },
  );
});
