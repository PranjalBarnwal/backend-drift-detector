# GitHub API Data Reference

This document maps GitHub API response fields to our system's usage.

## Issue Object (from GitHub API)

### ✅ Currently Captured Fields
```javascript
{
  number: 2,                    // ✅ Used: Entity identification
  title: "...",                 // ✅ Used: Display
  state: "open",                // ✅ Used: Status tracking
  user: { login: "..." },       // ✅ Used: Author tracking
  assignees: [...],             // ✅ Used: Who's working on it
  labels: [...],                // ✅ Used: Classification, blocker detection
  milestone: {...},             // ✅ Used: Sprint association
  comments: 0,                  // ✅ Used: Activity metric
  created_at: "...",            // ✅ Used: Age calculation
  updated_at: "...",            // ✅ Used: Staleness detection
  closed_at: "...",             // ✅ Used: Completion tracking
  html_url: "...",              // ✅ Used: Traceability link
  body: "...",                  // ✅ Used: Cross-repo refs, blocker detection
}
```

### 🔍 Additional Useful Fields (Not Currently Used)
```javascript
{
  // Engagement metrics
  reactions: {                  // 💡 COULD USE: Team engagement signals
    total_count: 0,
    '+1': 0, '-1': 0, 'heart': 0, 'rocket': 0
  },
  
  // Assignee details
  assignee: {...},              // ✅ Already captured via assignees[]
  
  // State reason
  state_reason: null,           // 💡 COULD USE: "completed" vs "not_planned"
  
  // Timeline
  timeline_url: "...",          // ✅ Used: Fetched separately
  
  // Dependencies (GitHub feature)
  issue_dependencies_summary: { // 💡 COULD USE: Blocker detection
    blocked_by: 0,
    blocking: 0
  },
  
  // Sub-issues (GitHub Projects)
  sub_issues_summary: {         // 💡 COULD USE: Progress tracking
    total: 0,
    completed: 0,
    percent_completed: 0
  },
  
  // Association
  author_association: "MEMBER", // 💡 COULD USE: Team vs external contributor
  
  // Locking
  locked: false,                // 💡 COULD USE: Frozen discussions
  active_lock_reason: null,
}
```

---

## Pull Request Object (from GitHub API)

### ✅ Currently Captured Fields
```javascript
{
  number: 4,                    // ✅ Used: Entity identification
  title: "...",                 // ✅ Used: Display
  state: "open",                // ✅ Used: Status tracking
  draft: false,                 // ✅ Used: Ready for review check
  user: { login: "..." },       // ✅ Used: Author tracking
  assignees: [...],             // ✅ Used: Who's working
  requested_reviewers: [...],   // ✅ Used: Review bottleneck detection
  labels: [...],                // ✅ Used: Classification
  milestone: {...},             // ✅ Used: Sprint association
  created_at: "...",            // ✅ Used: Age calculation
  updated_at: "...",            // ✅ Used: Staleness detection
  closed_at: "...",             // ✅ Used: Completion
  merged_at: "...",             // ✅ Used: Merge tracking
  html_url: "...",              // ✅ Used: Traceability
  body: "...",                  // ✅ Used: Cross-repo refs, blockers
  head: { ref: "..." },         // ✅ Used: Branch tracking
  base: { ref: "..." },         // ✅ Used: Target branch
}
```

### 🔍 Additional Useful Fields (Not Currently Used)
```javascript
{
  // Merge details
  mergeable: true,              // ❌ MISSING! SHOULD ADD: Merge conflicts
  mergeable_state: "clean",     // ❌ MISSING! SHOULD ADD: "clean", "dirty", "unstable"
  merged: false,                // ✅ Already captured
  merge_commit_sha: "...",      // 💡 COULD USE: Commit tracking
  merged_by: {...},             // ✅ Already captured
  
  // Review state
  requested_teams: [],          // 💡 COULD USE: Team review requests
  
  // Code changes (IMPORTANT!)
  additions: 150,               // ❌ MISSING! SHOULD ADD: Code volume
  deletions: 50,                // ❌ MISSING! SHOULD ADD: Code volume
  changed_files: 5,             // ❌ MISSING! SHOULD ADD: Scope
  commits: 3,                   // ❌ MISSING! SHOULD ADD: Activity
  
  // CI/CD (CRITICAL!)
  statuses_url: "...",          // ✅ Fetched separately via fetchPRStatus()
  
  // Auto-merge
  auto_merge: null,             // 💡 COULD USE: Automated workflows
  
  // Association
  author_association: "MEMBER", // 💡 COULD USE: Team vs external
  
  // Comments
  comments: 2,                  // ✅ Used: Activity metric
  review_comments: 5,           // ❌ MISSING! SHOULD ADD: Review activity
}
```

---

## What We're Missing (SHOULD ADD)

### 🚨 Critical for Drift Detection

1. **PR Code Changes** (already in normalizer but let me verify):
   ```javascript
   additions: 150,      // Size of change
   deletions: 50,       // Complexity indicator
   changed_files: 5,    // Scope
   commits: 3,          // Activity level
   ```
   **Usage:** Large PRs = harder to review = more likely to stall

2. **Mergeable State**:
   ```javascript
   mergeable: true,           // Can it be merged?
   mergeable_state: "clean"   // "clean" | "dirty" | "unstable" | "unknown"
   ```
   **Usage:** Merge conflicts = blocker

3. **Review Comments Count**:
   ```javascript
   review_comments: 5  // Code review comments (not issue comments)
   ```
   **Usage:** High review comments = active discussion or many changes needed

4. **State Reason**:
   ```javascript
   state_reason: "completed" | "not_planned" | "reopened"
   ```
   **Usage:** Why was it closed? Completed vs abandoned

### 💡 Nice-to-Have (Lower Priority)

5. **Dependencies** (GitHub native feature):
   ```javascript
   issue_dependencies_summary: {
     blocked_by: 2,    // Blocked by 2 other issues
     blocking: 3       // Blocking 3 other issues
   }
   ```
   **Usage:** Better blocker detection (but may not be widely used)

6. **Author Association**:
   ```javascript
   author_association: "MEMBER" | "CONTRIBUTOR" | "FIRST_TIME_CONTRIBUTOR"
   ```
   **Usage:** External contributors may need more support

7. **Reactions**:
   ```javascript
   reactions: { total_count: 5, '+1': 3, 'rocket': 2 }
   ```
   **Usage:** Team engagement/priority signals

---

## Updated Normalizer Strategy

### Phase 1.3 Update Plan
When we implement the collection pipeline, I'll update the normalizer to capture:

**HIGH PRIORITY (Add Now):**
- ✅ PR additions/deletions/changed_files/commits (already in normalizer!)
- ❌ PR mergeable/mergeable_state (ADD THIS)
- ❌ PR review_comments count (ADD THIS)
- ❌ Issue/PR state_reason (ADD THIS)

**MEDIUM PRIORITY (Add in Stage 2):**
- Author association (team vs external)
- Issue dependencies (if available)

**LOW PRIORITY (Maybe Later):**
- Reactions (engagement signals)
- Auto-merge settings

---

## Current Normalizer Status

Let me check what we're already capturing...

### ✅ Already Captured (Good!)
- Basic fields (title, state, dates, author, assignees, labels, milestone)
- Activity metrics (comment count, age, staleness)
- PR specifics: draft, reviewers, branches
- **PR code changes: additions, deletions, changed_files, commits** ✅

### ❌ Need to Add
- `mergeable` and `mergeable_state` for PRs
- `review_comments` count
- `state_reason` for issues/PRs
- `author_association`

---

## Action Items

**For Phase 1.3 (Collection Pipeline):**
1. ✅ Verify PR code metrics are captured (additions, deletions, etc.)
2. ❌ Add `mergeable` and `mergeable_state` to PR normalization
3. ❌ Add `review_comments` count
4. ❌ Add `state_reason` to both issues and PRs
5. ❌ Add `author_association` (useful for Stage 2)

**Storage Strategy:**
- Store **complete raw response** in `raw_github_data` collection (for debugging)
- Store **normalized subset** in `current_state` collection (for processing)
- This gives us flexibility to extract more fields later without re-fetching

---

## Notes

**Why store raw data?**
- GitHub API responses are rich and complex
- We may discover we need additional fields during Stage 2-5
- Raw data allows re-normalization without API calls
- Helpful for debugging and traceability

**Trade-off:**
- More storage space
- But MongoDB compresses well
- And we only store once per collection run
- Worth it for flexibility during hackathon!
