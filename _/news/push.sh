#!/usr/bin/env bash
set -euo pipefail

corpus beta push _/news:today
corpus beta push _/news:thisweek
corpus beta push _/news:thismonth
corpus beta push _/news:latest
