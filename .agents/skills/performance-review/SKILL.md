---
name: performance-review
description: Identify N+1 database queries, unbounded collections, and missing query constraints.
triggers: performance review, n+1 query, slow query, unbounded query, query optimization
allowed-tools: read, list_dir, grep
---

# Performance Review

Identify database and compute bottlenecks across backend endpoints.

## Inspection Checklist

### 1. N+1 Database Query Loops

Queries executed inside loops over collections degrade performance under load.

Inspection steps:
1. Locate loops over result sets.
2. Check whether child relations trigger additional queries inside the iteration.
3. Suggest bulk prefetching or join operations to load child entities in one round trip.

### 2. Unbounded Result Sets

Endpoints querying collections without limits create memory pressure and slow responses.

Inspection steps:
1. Verify query pagination or fixed limits on collection endpoints.
2. Ensure database ordering uses indexed columns.
