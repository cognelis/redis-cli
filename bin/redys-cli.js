#!/usr/bin/env node
import { main, reportError } from '../src/cli.js';
main().catch(reportError);
