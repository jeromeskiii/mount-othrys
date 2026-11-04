---
name: security-review
description: Inspect endpoints, data models, and queries for cross-tenant data leaks, IDOR, and unauthorized access.
triggers: security review, check for idor, access control, authz, data leak
allowed-tools: read, list_dir, grep
---

# Security Review

Verify access control and tenant isolation across application endpoints and queries.

## Scope

Review the target endpoint, model, or handler. Trace data flow before concluding whether a check exists.

Report confirmed issues with concrete remediations.

## Priority Vulnerability Patterns

### 1. Cross-Tenant Object Access (IDOR)

An endpoint accepts an identifier from user input without verifying organization or tenant ownership.

Flow verification:
1. Identify where the parameter enters (request body, URL parameter, query string).
2. Trace where the parameter passes to database queries.
3. Verify that the query filters by tenant or organization identity from authenticated session context.

Unsafe pattern:
- `Model.get(id=user_input)` without scoping to the authenticated tenant.

Safe pattern:
- `Model.get(id=user_input, organization_id=session.organization_id)`.

### 2. Authorization and Role Enforcement

Verify that handlers check required roles or permissions before executing operations.
Read-only requests require view access; state changes require write access.
