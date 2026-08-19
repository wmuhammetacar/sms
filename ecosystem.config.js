module.exports = {
  apps: [
    {
      name: 'sms-panel',
      script: 'server/src/index.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '512M',
      kill_timeout: 15000,
      env: {
        NODE_ENV: 'production',
      },
      env_file: 'server/.env',
      out_file: 'server/server.log',
      error_file: 'server/server.log',
      merge_logs: true,
      time: true,
    },
  ],
};