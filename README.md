# geumul

A 3D pipeline for coding agents: build a model, light it, render it, and
export it, all from the command line.

Blender and its peers are built for a person at a viewport. An agent works in
text. It needs to describe a scene, change one thing, render it again, and
look at the picture to decide what to do next. geumul is that loop: scenes
are files an agent can read and edit, each command does one step, and every
render comes back as a file path the agent can open and look at.

It is the 3D companion to [shotkit](https://github.com/juliarvalenti/shotkit),
which takes screenshots and short videos for agents. geumul works the same
way: one line in, a file out, ready to read back.

## Status

Just started. Nothing here runs yet.

## The name

Geumul (그물) is Korean for a net. A mesh is a net of points and edges, and
that is what this tool builds.
