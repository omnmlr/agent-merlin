# Trusted local intent-evidence host integration

Integrated exact Core lane `5e0975c54d68bec3640b8e4e1d010a0c1d7d9a25` against main `974a59a81538852a73410cea2a644b9b5eaa8909`. Core source, tests and package scripts are unchanged from the lane. Root lock registration and browser CI gate are release integration changes.

Independent verification:
- Fresh lock install, strict typecheck, build, full standard/integration/Sprite tests **328/328**, zero failed or skipped, and root replay.
- Actual managed synthetic preview through fresh isolated Chromium: baseline width failed, corrected width passed, a regression of a protected property failed, and missing identity blocked verification. Coordinate ambiguity, exact answer/approval, subjective owner review, stale and foreign state, and unapproved bytes also tested. **4/4 browser cases passed.**
- Four additional actual browser integration suites passed: authenticated Core, managed synthetic worker, exact immutable preview Canvas, and explicit private voice review.

The new host remains disabled by default, registered fixture-only, with exact reviewed static bytes and private durable evidence. It does not establish live agent execution, external model/provider performance or production readiness; the full trusted Astra host projection and authorized connector qualification remain separate.
