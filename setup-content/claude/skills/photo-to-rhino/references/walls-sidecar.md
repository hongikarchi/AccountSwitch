# walls.json: photographs on walls, for a render

`fronts.py build` writes it into `<name>-walls/`, beside the pictures it names. `rhino-to-render` reads it (its `walls` setting). This page is the one place that states the format.

```json
{"format": "photo-to-rhino/walls", "version": 1, "units": "m", "model": "street.3dm", "walls": [
  {"id": "corner 1.1", "layer": "photo-to-rhino::photo wall::corner 1.1", "image": "corner-1.1.png",
   "origin": [0, 0, 0], "width": [9, 0, 0], "height": [0, 0, 12], "normal": [0, -1, 0], "photo": "p1", "rights": "own"}]}
```

- `layer` holds the plain parts of that one wall and nothing else, so no mesh carries two pictures and no texture coordinates are needed.
- `origin` is the picture's lower left corner in the model's frame, in metres. `width` and `height` are the vectors to its lower right and its upper left corner. `normal` points out of the building.
- For a model point p, u = (p - origin) . width / |width|², and v the same with `height`. A reader shows the picture only where u and v lie between 0 and 1, on faces that look along `normal`, over the object's own colour.
- `image` is a PNG with transparency, beside this file. Where it is see-through the wall keeps its colour, and the colour stored there is the wall's: nothing that was covered is left in the file.

## The mark

Every picture made from a photograph holds this line, as a PNG text chunk or a JPEG comment:

`keep-on-this-pc: shows a photograph of a wall`

A program that sends pictures out of the PC looks for that line in the file and refuses the picture, unless the project turned it on. A program that makes a new picture out of a marked one writes the line into it. A screenshot, a crop made elsewhere or a file saved by another program loses it.
