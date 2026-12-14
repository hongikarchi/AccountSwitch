# Example project folder

The files a project keeps for this skill, filled in for a made-up pavilion (no real place, building or client). Copy the folder into the project, name it in the project's `SKILLS.md`, and replace every value. `scripts/make_example.py <new folder>` makes the same copy with a tiny Rhino model beside it, to prove the skill on a PC first.

| File | What it holds | Read by |
|---|---|---|
| `render.yaml` | the project's values: the switch that keeps everything on this PC, the model, Blender, the place, terrain layers, the orthophoto on the terrain and photographs on walls (both commented out), looks, where results go | every script (`r2r_project.py`) |
| `render_cameras.yaml` | suns and looks for the model's named views, and cameras fixed outside the model (optional) | `render_rhino_views.py` |
| `render_materials.yaml` | rules from Rhino layers to material kinds, and where a kind's base colour comes from the model (optional) | `render_views_3dm.py --materials`, `mesh_3dm_layers.py --materials` |
| `material_board.yaml` | one entry a material: its text, its real size, the take picked | `gen_material_board.py`, `render_rhino_views.py` |
| `render_grade.yaml` | the grade of the whole set (optional) | `grade_still.py` |
| `prompts/<view name>.md` | one view's text, the PLACE section of its request | `gen_views_codex.py` |
| `prompts/_materials.md` | what each mask colour is in this project (optional) | `gen_views_codex.py` |

A project may also keep `prompts/_photo.md`, `_light.md` and `_season_<name>.md`: each replaces the shared text of the same name in the skill's `templates/prompts/`. Results go to `work/` and `ledger.csv` beside `render.yaml` unless `render.yaml` names other places; keep `work/` and reference pictures out of git. A path that must stay off a shared repository goes into `.env` beside `render.yaml`, also out of git.

## The view text

A view's `.md` holds no comments, because the whole file goes to the generator: every line is joined into one and sent as the PLACE section. So the notes are here.

- The file's name is the view's name: the named view in Rhino, or the entry in `render_cameras.yaml`.
- The text before `LIGHT:` is the place: facts of the model and what must not appear, no adjectives of mood. The shared keep rules (`_photo.md`) and the materials by mask colour are added by the tool, so the view's text does not repeat them.
- The paragraph after `LIGHT:` is used only with `--light view`, or in a second pass. With the default (`--light plain`) or `--light render` the light comes from the render.
- An optional first line `reference: <path from this folder>` names a look reference picture for this view.
- Name the model's stand-in trees as trees; a generator has read green prisms as timber posts.
- No film titles, directors, studios, real people or literal site names. Say what the place is ("a hillside above a valley"), not what it is called.
- `prompts/_materials.md` is one paragraph that says, mask colour by mask colour, what each material is here. It is appended to the MATERIALS section of every view.

## Scenes from a site photo

`gen_photo_scenes.py` takes a jobs file of this form, kept anywhere in the project:

```yaml
look: "overcast autumn morning, soft even light, natural colour"   # one line for every scene
photos: site_photos                                                # folder of the team's own photographs, from this file
jobs:
  - name: terrace                 # the scene's id: its folder and its takes
    photo: slope_01.jpg
    ratio: "3:2"                  # W:H
    crop: [0.0, 0.1, 1.0, 0.9]    # optional: left, top, right, bottom as shares of the photo
    prompt: "a timber terrace with a few chairs at the edge of the slope, two people standing far off"
```
