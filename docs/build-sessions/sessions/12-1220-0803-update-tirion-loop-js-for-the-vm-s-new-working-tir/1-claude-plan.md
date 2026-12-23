Update tirion-loop.js for the VM's new, working Tirion sandbox (bubblewrap). Change only these things. Do not edit BRIEF.md, package.json or eslint.config.js. Do not run the loop.

1. Tirion's access level and headless permission mode become configurable: env TIRION_ACCESS (default "workspace") and TIRION_PERMISSION_MODE (default "fail-on-ask"), used in the Tirion arguments instead of the hard-coded "auto" and "auto-approve-ask". Reason, as a short comment: with auto access or auto-approve-ask, Tirion asks to widen its sandbox and the request is granted, so it can write outside the workspace; with workspace + fail-on-ask, any request to go outside the workspace makes the run fail instead.
2. A run that fails because it asked for a permission (result exit_classification "permission_fail") is logged in tirion_done with status "permission_denied" and treated like any other failed run (one retry). Do not treat it as a usage limit.
3. Remove the sentences in the step prompt about the sandbox not being able to open sockets and the server tests failing with EPERM; the tests now run inside the sandbox. Replace them with: "Stay inside this folder: reading or writing anywhere else is refused and ends your run. Run npm test yourself before you finish."
4. Log TIRION_ACCESS and TIRION_PERMISSION_MODE in the loop_start event.

Then run node --check tirion-loop.js and npx eslint tirion-loop.js and fix anything they report.
