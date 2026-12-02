# chat-item-comments+open-items-links-compact

`chat-item-comments` gives an item's card a reply box and a paperclip that
takes the comment to the composer's comment mode (for attachments);
`open-items-links-compact` moves the Open items list into a panel opened from
the session header, a sheet over the composer on phones. Neither needs the
other, and they build together without a join.

With both present, taking a comment to the composer from a card inside the
panel would leave the panel up over the composer. The patch closes the panel
on a comment request (`useItemCommentRequest`), as it already closes for
"Show in conversation", and points the item-comments docs and the browser
test's description at the header's panel instead of the bar.
