# Internal Comments for Confluence

[![Check](https://github.com/srcplugins/atlassian-confluence-internal-comments/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/srcplugins/atlassian-confluence-internal-comments/actions/workflows/check.yml?query=branch%3Amain)

**Comments only your chosen groups can see.**

Discuss shared pages without everyone who can view them reading along. Internal Comments adds a thread to every page, blog post and live doc that only members of the groups you choose can read and add to. Confluence administrators choose the groups for the site, and space administrators can choose other groups for their space.

[Website](https://srcplugins.com/plugins/atlassian/internal-comments-for-confluence/)

## Features

- **Discuss a page with your team.** Select **Internal comments** under the title of a page, blog post or live doc to read its thread and add a comment of up to 2,000 characters of plain text. Invisible, direction-changing and private-use characters, and comments with nothing visible in them, are refused; line breaks show as written. The thread shows the oldest comments first, 50 at a time, with **Show more** for the rest.
- **Edit or delete your own comments.** Edited comments are marked as edited. Nobody can change or delete someone else's comment, administrators included.
- **Choose who can read them.** A Confluence administrator chooses up to 20 groups for the whole site in **Confluence administration**, under **Atlassian marketplace → Apps → Internal comments**. A space administrator who belongs to the groups that read in their space can choose up to 20 other groups for it in **Space settings → Integrations → Internal comments**; while a space's list is empty, the site's groups apply. A space administrator whose save would end their own access (an empty list while they aren't in the site's groups, or groups they belong to none of) is asked first: nothing is saved until they choose **Save and end my access**. After it they can no longer read the space's internal comments or open its settings; when the list was emptied while the site has groups, the page says that the site's groups apply without naming them. A Confluence administrator can choose groups for the space again, and is never asked. While neither the space nor the site has groups, a space administrator also needs to be a Confluence administrator to choose the space's. A group deleted from Confluence stays in a list, marked "(no longer exists)" and letting nobody in, until an administrator removes it; a renamed group shows its new name. Each settings page shows who last changed its list, and when. A Confluence administrator who isn't a space administrator changes the site's groups, not a space's.
- **Checked on every request.** Before any comment is read or written, the app checks, as you, that you can view the page now and that you belong to one of the chosen groups. Anyone else sees only "You can't see internal comments on this page.", which doesn't say which check failed. The app reads at most 1,000 of a person's group memberships: someone in more groups than that is refused unless a chosen group is among the 1,000 read.

Requests without a signed-in account are refused.

For setup, usage and troubleshooting, see the [website documentation](https://srcplugins.com/plugins/atlassian/internal-comments-for-confluence/).

## Changes to Confluence

- **On install:** adds **Internal comments** under the title of pages, blog posts and live docs, a page under **Apps** in Confluence administration, and a page under **Integrations** in each space's settings. Until an administrator chooses groups, the thread says internal comments aren't set up yet.
- **In everyday use:** the app writes nothing to Confluence. Comments are kept in the app's storage, not as Confluence comments, so they don't appear in Confluence's comments, notifications, search, exports, page copies or Rovo answers. Confluence's own comments stay visible to everyone who can view the page.
- **Moving a page:** its thread moves with it. Once a page is in another space, the groups that read there decide who sees its comments, so check that space's groups before moving a page whose comments shouldn't reach them.
- **Archived, draft and trashed content:** the thread can't be opened until the content is current again; archived content and drafts say so. A trashed or deleted page's comments stay in the app's storage.

## Permissions

Requests to Confluence run as the current user. Reading and adding comments needs permission to view the page and membership of a chosen group. Choosing the site's groups needs Confluence administrator permission; choosing a space's groups needs space administrator permission for that space, and either membership of the groups that read there or Confluence administrator permission.

| Scope                      | Purpose                                                                                                                |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `read:blogpost:confluence` | Read the blog post as the current user, to check they can view it and find its space.                                  |
| `read:confluence-groups`   | Find the groups an administrator searches for and chooses, by name and ID.                                             |
| `read:confluence-user`     | Read the current user's group memberships and whether they administer Confluence.                                      |
| `read:page:confluence`     | Read the page or live doc as the current user, to check they can view it and find its space.                           |
| `read:space:confluence`    | Check whether the current user administers the space whose groups they change.                                         |
| `report:personal-data`     | Report the account IDs of comment authors and list changers to Atlassian each week, so closed accounts are anonymized. |
| `storage:app`              | Keep comments and the chosen groups in the app's Forge storage.                                                        |

## Data

Atlassian Forge stores each comment's text, the page it belongs to, its author's account ID and when it was written and edited; the chosen groups' IDs and names for the site and each space, with the account ID of the administrator who last changed each list and when; and those account IDs, for Atlassian's weekly personal data report. Only a comment's author can delete it, while they can still open the thread. When Atlassian reports an account closed, its comments keep their text and show **Former user** as the author, and they stay until the app is uninstalled; a group list it changed last shows a former user. The app doesn't send data outside Atlassian or log comment text, group names or account IDs. After uninstalling, Forge keeps app data for 28 days, and reinstalling doesn't restore it automatically.

## Support

For questions, bug reports, or feature requests, email **support@srcplugins.com** or open an issue on [**GitHub**](https://github.com/srcplugins/atlassian-confluence-internal-comments/issues).

## License

Licensed under the [Apache License 2.0](LICENSE.md).

Third-party components and licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
