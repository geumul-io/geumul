# geumul's example

A project to try geumul on. The app made this folder when you pressed
**Try an example**. It's yours: change it, add to it, or delete it.

- `scenes/example.scene.json` is a scene: a few shapes on a plinth, two
  lights and a camera. Open it in the studio, move things, and the file
  changes. Change the file, and the studio follows.
- Put 3D models (`.glb`) in this folder and they show up in the Library.

From a terminal in this folder:

```sh
geumul set example lights.key.intensity=4   # change a value; the studio follows
geumul render example                       # a picture of the scene
geumul add model.glb                        # save versions of a model
```
