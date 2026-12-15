import { describe, expect, it } from 'vitest';
import { describeFailure } from './client.js';

describe('describeFailure', () => {
  it('keeps the status and Discord error code of an HTTP answer, nothing else', () => {
    const error = Object.assign(new Error('Missing Access'), {
      status: 403,
      code: 50001,
      requestBody: { json: { content: 'secret answer' } },
      url: 'https://discord.com/api/v10/interactions/1/token-in-url/callback',
    });
    const failure = describeFailure(error);
    expect(failure).toEqual({
      message: 'Discord answered 403 (code 50001)',
      status: 403,
      unauthorized: false,
      fatal: false,
    });
    expect(JSON.stringify(failure)).not.toMatch(/secret|token-in-url|Missing/);
  });

  it('marks a 401 as a refused token', () => {
    expect(describeFailure({ status: 401, code: 0 })).toMatchObject({
      unauthorized: true,
      fatal: true,
    });
  });

  it('gives only the code of a network error, also from its cause', () => {
    expect(describeFailure(Object.assign(new Error('x'), { code: 'ECONNRESET' })).message).toBe(
      'Network error ECONNRESET',
    );
    expect(
      describeFailure(new Error('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }))
        .message,
    ).toBe('Network error UND_ERR_CONNECT_TIMEOUT');
    expect(describeFailure(Object.assign(new Error('x'), { code: 'not a code' })).message).toBe(
      'Unknown error',
    );
  });

  it("names the gateway's own fatal errors", () => {
    expect(describeFailure(new Error('Authentication failed'))).toEqual({
      message: 'Gateway: Authentication failed',
      status: null,
      unauthorized: true,
      fatal: true,
    });
    expect(describeFailure(new Error('Used disallowed intents'))).toMatchObject({
      unauthorized: false,
      fatal: true,
    });
  });

  it('never repeats the message of any other error', () => {
    expect(describeFailure(new Error('token abc.def.ghi leaked'))).toEqual({
      message: 'Unknown error',
      status: null,
      unauthorized: false,
      fatal: false,
    });
    expect(describeFailure(undefined).message).toBe('Unknown error');
  });
});
