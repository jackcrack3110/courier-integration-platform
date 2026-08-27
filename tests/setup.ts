process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL ??= 'silent';
process.env.DATABASE_URL ??=
  'postgresql://courier:courier@localhost:5432/courier_platform_test?schema=public';
process.env.REDIS_URL ??= 'redis://localhost:6379';
process.env.URBANEBOLT_USERNAME ??= 'test-user';
process.env.URBANEBOLT_PASSWORD ??= 'test-password';
process.env.URBANEBOLT_CUSTOMER_CODE ??= 'TESTCUST0001';
