# Changelog

User-facing changes in each released version of Internal Comments for Confluence.

## 1.0.0 (unreleased)

- Read and add internal comments on a page, blog post or live doc: plain text of up to 2,000 characters that only members of the chosen groups who can view the content see.
- Edit or delete your own comments. Edited comments are marked as edited.
- Confluence administrators choose up to 20 groups for the site, and space administrators can choose other groups for their space.
- Each settings page shows who last changed its group list and when, and says when a choice isn't saved yet.
- A space administrator whose save would end their own access to the space's internal comments is asked to confirm it first.
- Every request checks, as you, that you can view the content now and belong to a chosen group. The app reads at most 1,000 of a person's group memberships.
- Comments with invisible, direction-changing or private-use characters, or with nothing visible in them, are refused.
- A comment's line breaks show as written, and the England, Scotland and Wales flags are accepted.
- Adding a comment again after its answer was lost never adds it twice.
- Settings pages mark a group deleted from Confluence as no longer existing and show a renamed group's new name. A Confluence administrator can replace a group list that can't be read.
- Archived content and drafts say why they have no internal comments.
- Problems appear beside the comment or control they concern and are announced to screen readers.
- When Atlassian reports an account closed, its comments keep their text and show **Former user**, and a group list it changed last shows a former user.
