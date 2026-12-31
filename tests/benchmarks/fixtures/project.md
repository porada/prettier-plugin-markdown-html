# Contact Sheet

![Build passing](https://example.com/build.svg)

Turn a folder of photos into a printable index. Each thumbnail carries the
original filename so you can mark your picks on paper and find the full-size
photos later.

[Quick start](#quick-start) · [Page layout](#page-layout) · [Shortcuts](#shortcuts)

## Quick Start

Download the archive for your platform, unpack it, and put the `sheet` executable
on your path. Try it on a small folder first.

```sh
sheet preview ./photos
```

1. Choose a paper size from the toolbar.
2. Drag a photo to move it to a different row.
3. Press `Enter` to open the selected photo at full size.
4. Choose **Export** to save the sheet as a PDF.

The preview remembers the order of your photos until you close it. To reuse a
layout, save a [preset] before closing the window.

## Printing From the Command Line

To print a proof of yesterday’s shoot, put four photos in each row and leave a
wide margin for notes.

```sh
sheet export ./harbor --columns 4 --margin 20 --output harbor.pdf
```

The command prints a summary when the file is ready.

```text
48 photos
4 columns, 6 rows per page
2 pages saved to harbor.pdf
```

> The exporter skips files it cannot read. Check the photo count before you
> send the PDF to the printer.

## Page Layout

Measurements are in millimeters. The margin applies to all four edges of the
page, and the gap applies between rows and columns.

| Option      | Default | Description                 |
| ----------- | ------- | --------------------------- |
| `--columns` | `5`     | Photos in each row          |
| `--gap`     | `3`     | Space between thumbnails    |
| `--margin`  | `12`    | Space around the grid       |
| `--paper`   | `A4`    | Paper size in the final PDF |

Each row has enough room for the tallest photo it contains. Landscape photos
keep their original proportions. To fit more rows on a page, increase the
number of columns or choose a larger paper size.

### Captions

By default, each caption shows the filename without its extension. Use
`--caption date` to print the capture date instead.

- If the camera recorded a time zone, the caption uses local camera time.
- If the date is missing, the caption falls back to the filename.
- If the caption spans two lines, the next row moves down to make room.

### Saving a Preset

Choose **Save Preset** in the preview and give the layout a name. The saved
file contains only layout settings, so you can use it with any folder.

```json
{
    "columns": 4,
    "gap": 5,
    "margin": 20,
    "paper": "A4"
}
```

Pass the saved file to the exporter to use the same layout for another shoot.

```sh
sheet export ./market --preset proof.json --output market.pdf
```

Command-line options override the values in the preset for a single export.

## Shortcuts

The preview accepts keyboard shortcuts while the grid has focus. Press `Esc`
to return to the grid from a full-size photo.

| Key     | Action                       |
| ------- | ---------------------------- |
| `Space` | Include or exclude the photo |
| `Home`  | Jump to the first photo      |
| `End`   | Jump to the last photo       |

## Troubleshooting

### Why Are the Photos Out of Order?

The exporter sorts by filename. For a shoot that spans two cameras, try
`--sort date` and check that both clocks show the same time.

### Why Does the Last Row Move to a New Page?

The exporter keeps each row and its captions together. Check the [page layout]
and reduce the gap if the last row only just misses the bottom margin.

[page layout]: #page-layout
[preset]: #saving-a-preset
