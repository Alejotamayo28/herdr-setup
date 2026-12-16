# Herdr Setup

Configuración comunitaria para Herdr App y Herdr Terminal en Omarchy. Incluye Spaces con categorías, worktrees y contador de actividad de agentes, atajos, LazyGit y confirmación de copiado.

Este proyecto no es oficial ni está afiliado con Herdr. Algunos módulos son derivados modificados de Herdr App 0.1.21.

## Restaurar

Instala Herdr App, Herdr Core, Herdr Terminal y Python 3. Para el menú Git necesitas Git y LazyGit. La verificación de copiado en Wayland usa wl-clipboard. La configuración se preparó con Herdr App 0.1.21 y depende de los módulos e iconos que instala Herdr.

Abre la app una vez para inicializar los módulos de fábrica. Desde la raíz de este repositorio ejecuta lo siguiente.

```bash
./install.sh
for mod in app/mods/*; do herdr-app check "$HOME/.config/herdr-app/mods/${mod##*/}"; done
herdr-app do layout.switch --name personal
```

El instalador copia los módulos personales, el tema, el layout, los atajos y las preferencias de la app, el archivo de configuración de la terminal y los scripts del árbol de agentes. Sustituye los archivos de destino que difieran y guarda sus versiones anteriores en el directorio que imprime bajo ~/.local/state/herdr-restore-*. Para revertir, restaura esas copias en las rutas equivalentes bajo tu HOME. Los archivos nuevos no tienen copia previa.

## Integraciones opcionales

- Para el árbol de agentes, inicializa Codex, Claude Code y Pi. Comprueba que existen ~/.codex/hooks.json y ~/.claude/settings.json con objetos JSON válidos. Si falta alguno, crea únicamente el que falta con el contenido `{}`. Ejecuta `python3 ~/.local/share/herdr-agent-tree/install.py` para añadir los hooks y la extensión de Pi. Revisa los permisos con `/hooks`, recarga Pi y abre sesiones nuevas. Consulta [la guía del tracker](integrations/agent-tree/README.md).
- Para las integraciones nativas de Herdr Terminal, consulta `herdr integration status` y usa `herdr integration install codex` o `herdr integration install claude` si faltan.
- Integra [la preferencia de copia](integrations/codex/tui.toml) en la sección tui de ~/.codex/config.toml, sin duplicarla.
- Añade [la regla de ventana](integrations/omarchy/herdr.lua) al final de ~/.config/hypr/hyprland.lua si aún no existe. Permite que Super + V use el pegado de terminal en Herdr App. Valida con `hyprctl reload` y `hyprctl configerrors`.

## Uso y actualización

| Combinación | Acción |
|---|---|
| Ctrl + Shift + H o Ctrl + Space y / | Shortcuts |
| Ctrl + Space y W | Navegar por Spaces con H J K L |
| C, R, M dentro del selector | Crear carpeta, renombrar carpeta, mover espacio |
| Shift + J / K dentro del selector | Reordenar |
| Ctrl + Space y G G | LazyGit en el panel actual |

Para guardar nuevos cambios, ejecuta `./backup.sh`, revisa `git status` y `git diff` antes de hacer commit. El script toma una copia de los archivos seleccionados y aplica al layout las preferencias de tamaño y tema. No elimina archivos obsoletos, no actualiza los fragmentos opcionales ni publica en GitHub. La información de cada repositorio se compara con la rama upstream configurada localmente.

La copia excluye conversaciones, credenciales, sesiones, datos de actividad, asociaciones de espacios, nombres de categorías locales y estados de ventana. Las categorías automáticas se reconstruyen al abrir proyectos. No agregues a Git los archivos completos de configuración de otros agentes.

Para probar el tracker ejecuta `python3 -B -m unittest discover -s integrations/agent-tree`.

## Licencia

Distribuido bajo Apache License 2.0. Consulta [LICENSE](LICENSE) y [NOTICE](NOTICE) para conocer la licencia y las atribuciones de los módulos derivados.
