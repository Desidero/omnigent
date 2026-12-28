# space-item-links+space-outdated-page

Joins: web/src/spaces/host/spaceBridge.ts

Each series adds a method to the bridge at the same place: `openItem` (a link to
one record) and `setSuperseded` (a newer version is out). Neither calls the
other. `openItem` comes first.
