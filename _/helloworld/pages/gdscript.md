---
url: "https://docs.godotengine.org/en/stable/tutorials/scripting/gdscript/gdscript_basics.html"
title: "Hello World in GDScript"
description: "Godot runs the _ready callback when a node and its children are ready in the scene tree."
---

```gdscript
extends Node

func _ready():
    print("Hello, World!")
```

Attach this script to a Node in a Godot scene and run the scene. Read the greeting in the Output panel.
