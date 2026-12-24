#!/bin/sh
# A Muse host that reads every frame and answers none, for the
# `muse::session` unit tests. Exec'd in place: never copy or write it first
# (Linux ETXTBSY, wiki `engineering/test-fixture-exec-safety`).
#
# Never `exec cat >/dev/null`: the exec'd cat's stdout is /dev/null, so the
# host's stdout pipe closes at once and a test waiting out a timeout under
# `start_paused` races that EOF ("Muse stdout closed"). This shell holds
# stdout open until its stdin closes.
cat >/dev/null
