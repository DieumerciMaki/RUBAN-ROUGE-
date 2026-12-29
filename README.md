# Projet Présence RR

Application complète de gestion du clan R>>R sur Call of Duty: Mobile, avec frontend, API Python et base SQLite persistante.

## Lancer l’application

1. Double-cliquez sur `run-local.bat` (ou exécutez `python backend/server.py`).
2. Ouvrez `http://127.0.0.1:8000/` pour le site public.
3. Le nouveau Command Center privé est disponible sur `http://127.0.0.1:8000/portal`.
4. L’ancienne interface reste accessible sur `http://127.0.0.1:8000/legacy` comme solution de secours.

Python 3.9 ou supérieur suffit : aucune installation de dépendance n’est nécessaire.

## Fonctionnalités connectées

- site public responsive avec identité 3D, divisions BR/MP, staff, activités et recrutement ;
- candidatures publiques enregistrées puis traitées depuis l’espace administrateur ;
- ajout, modification et suppression des joueurs avec suffixe automatique `R><R` ;
- ajout et suppression des événements ;
- saisie et sauvegarde des présences par événement ;
- paramètres d’équipe persistants ;
- matchs joués et taux de présence calculés automatiquement depuis les présences ;
- tableaux, classements et indicateurs alimentés depuis la base.

## Connexion et rôles

- Sur une base vide, définissez et confirmez le mot de passe de MOBUTU dans le terminal au premier lancement (12 caractères minimum). Les comptes existants restent inchangés.
- Les bases locales et les captures sont exclues de Git. Sauvegardez-les séparément avant de changer de machine.
- Les joueurs ne s’inscrivent pas eux-mêmes : le capitaine crée leur profil et leur remet un identifiant et un mot de passe initial.
- Capacité d’effectif : 30 joueurs Multijoueur et 30 joueurs Battle Royale.
- Chaque opération possède une fiche de statistiques cliquable. Le premier rapport envoyé alimente l’espace interne, accepte une capture PNG/JPG/WebP et est ensuite verrouillé pour empêcher les doubles envois entre capitaines. Seul MOBUTU peut ensuite publier séparément ce résultat dans le palmarès du site officiel.
- Chaque capitaine est isolé par équipe : APEX, TA, TB et TC ne voient et ne gèrent que leur propre effectif et leurs opérations ; les capitaines BR sont limités à l’ÉQUIPE SPÉCIALE BR. MOBUTU conserve la vision globale.
- Pour publier, MOBUTU ouvre le rapport dans Opérations et confirme « Publier sur le site officiel ».
- **Administrateur** : accès complet et attribution des rôles dans « Comptes & rôles ».
- **Vice-capitaine** : gestion des joueurs, événements et présences.
- **Membre** : consultation des statistiques, du classement et de l’évolution.

Les nouveaux comptes commencent avec le rôle Membre.

## Vérification locale

Lancez `python -B -m unittest discover -s tests` depuis la racine. Le test démarre un serveur local sur un port libre avec une base temporaire. Il vérifie les restrictions par équipe, le verrouillage et la visibilité des captures avant et après publication.

## Architecture

- `frontend/public.html` et `frontend/portal.html` : accueil public et portail privé ;
- `frontend/index.html` : ancienne interface ;
- `backend/server.py` : serveur web et API REST ;
- `database/presence_rr.db` : base SQLite ;
- `run-local.bat` : démarrage sous Windows.

Les données restent enregistrées après redémarrage. Three.js, Chart.js et les polices utilisent un CDN et nécessitent Internet pour leur chargement visuel complet. La scène 3D est entièrement construite en code et n’utilise aucun visuel généré par IA.
