#!/usr/bin/env node
// The npm package `kition` is the short name of `@kition/cli`: this starts its launcher, which takes
// the arguments, standard input and output, and the exit status from here.
await import(new URL('cli.js', import.meta.resolve('@kition/cli')).href)
