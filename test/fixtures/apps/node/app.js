require('node:http').createServer((req, res) => res.end('node')).listen(process.env.PORT);
