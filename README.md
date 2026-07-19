# Projet Présence RR

Application complète de gestion du clan R>>R sur Call of Duty: Mobile, avec frontend, API Python et base SQLite persistante.

## Lancer l’application

1. Double-cliquez sur `run-local.bat` (ou exécutez `python backend/server.py`).
2. Ouvrez `http://127.0.0.1:8000/`.

Python 3.9 ou supérieur suffit : aucune installation de dépendance n’est nécessaire.

## Fonctionnalités connectées

- ajout, modification et suppression des joueurs avec suffixe automatique `R><R` ;
- ajout et suppression des événements ;
- saisie et sauvegarde des présences par événement ;
- paramètres d’équipe persistants ;
- matchs joués et taux de présence calculés automatiquement depuis les présences ;
- tableaux, classements et indicateurs alimentés depuis la base.

## Connexion et rôles

- Compte administrateur initial : `BROKMAN` / `Admin@123`.
- **Administrateur** : accès complet et attribution des rôles dans « Comptes & rôles ».
- **Vice-capitaine** : gestion des joueurs, événements et présences.
- **Membre** : consultation des statistiques, du classement et de l’évolution.

Les nouveaux comptes commencent avec le rôle Membre.

## Architecture

- `frontend/index.html` : frontend HTML/CSS/JavaScript ;
- `backend/server.py` : serveur web et API REST ;
- `database/presence_rr.db` : base SQLite ;
- `run-local.bat` : démarrage sous Windows.

Les données restent enregistrées après redémarrage. Chart.js et les polices utilisent un CDN et nécessitent Internet pour leur chargement visuel.
