// Dev-server proxy: /api and /hubs go to the Makhazin API.
// The target defaults to `dotnet run` (http://localhost:5080); set MAKHAZIN_API to use another one,
// for example `MAKHAZIN_API=http://localhost:5090 npm start` (PowerShell: $env:MAKHAZIN_API=...).
const target = process.env.MAKHAZIN_API || 'http://localhost:5080';

module.exports = {
  '/api': { target, secure: false, changeOrigin: false },
  '/hubs': { target, secure: false, ws: true },
};
