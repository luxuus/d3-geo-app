# TODO

## Chargement des niveaux fins

Le drill-down télécharge le fichier complet du niveau suivant avant de filtrer
les enfants du parent cliqué. Sur les niveaux fins, le volume est sans rapport
avec ce qui est affiché : cliquer sur un arrondissement français charge
`gadm41_FRA_5.json` (19 Mo, 36 603 features) pour n'en dessiner que quelques
dizaines.

Pistes :

- découper les fichiers par parent (`gadm41_FRA_5_FRA.1.1_1.json`), ce qui
  déplace le coût dans le pipeline mais multiplie le nombre de fichiers ;
- passer la sortie en TopoJSON — gain de taille important à topologie partagée,
  et `topojson.feature()` permet d'extraire un sous-ensemble sans tout parser ;
- charger en tâche de fond le niveau suivant dès qu'une région est survolée.

## Simplification trop agressive en bas de hiérarchie

`SIMPLIFY_PERCENT=1%` est calibré pour la vue globe. Aux niveaux ADM_3 et
au-delà, le trait devient visiblement anguleux : les côtes du Morbihan sont
rendues en segments droits à l'échelle de l'arrondissement.

Le pipeline simplifie une seule fois, au niveau le plus fin, puis dissout vers
le haut — c'est ce qui garantit la cohérence topologique entre niveaux (voir
`scripts/README.md`). Baisser le pourcentage améliorerait les niveaux fins mais
alourdirait tous les fichiers, y compris l'ADM_0 global chargé au démarrage.

Pistes :

- générer deux tirages par pays (un pour la vue globe, un pour le zoom) et
  basculer selon l'échelle de la projection ;
- calibrer `SIMPLIFY_PERCENT` par niveau plutôt que globalement, en acceptant
  de perdre l'alignement exact entre un niveau et son parent.
