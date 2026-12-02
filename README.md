# Tarot entre potes 🃏

Tarot à 3, 4 ou 5 joueurs sur téléphone, règles FFT, comptage des points automatique.

**Jouer :** https://coucou330.github.io/tarot/

## Comment ça marche
1. Chacun ouvre le site et choisit un pseudo + un avatar (gardés sur le téléphone).
2. Un joueur **crée une table**.
3. Elle apparaît sur l'accueil de tout le monde : les autres touchent **Rejoindre**. L'hôte lance quand tout le monde est là.

Le téléphone de l'hôte fait tourner la partie ; les messages passent par deux relais MQTT publics et gratuits (EMQX et HiveMQ, en parallèle). Aucun serveur à payer : le site est 100 % statique sur GitHub Pages.
- L'hôte doit garder l'appli ouverte (l'écran reste allumé automatiquement).
- Si quelqu'un recharge ou perd le réseau, il revient à sa place automatiquement. Si l'hôte recharge, la partie reprend où elle en était.

## Règles gérées
Enchères (Petite, Garde, Garde sans, Garde contre), chien et écart (ni roi ni bout), appel du roi à 5, obligation de fournir / couper / monter, Excuse, poignées (simple/double/triple), petit au bout, petit sec (redistribution), feuille de marque.

Pas encore : chelem.

## Idées pour plus tard
- Comptes persistants et stats par joueur
- Règles en option (chelem, variantes)
- Salons : plusieurs tables hébergées par un serveur, sans dépendre du téléphone de l'hôte

## Fichiers
- `engine.js` — moteur de jeu (règles, marque), sans dépendance
- `app.js` — interface + réseau
- `style.css`, `index.html`
