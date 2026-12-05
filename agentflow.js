#!/usr/bin/env node
import { startServer } from "./src/server.js";
import { openAppInterface } from "./src/platform.js";

const port = Number(process.env.PORT || 4321);
const url = `http://127.0.0.1:${port}`;

startServer(port, () => {
  console.log(`\nAgentFlow Studio (${process.platform}) running at ${url}`);
  openAppInterface(url);
});