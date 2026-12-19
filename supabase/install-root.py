"""Alta inicial desde una terminal privada con conexión postgres de confianza."""
import getpass
import os
import sys
from uuid import UUID

import psycopg


def main():
    if not sys.stdin.isatty() or not os.getenv("PGHOST"):
        sys.exit("Se requiere terminal interactiva y PGHOST configurado.")
    print("Servidor", os.environ["PGHOST"])
    uid = UUID(input("UUID verificado en Auth: ").strip())
    email = input("Correo confirmado: ").strip().lower()
    password = getpass.getpass("Nueva contraseña de root: ")
    if len(password.strip()) < 12 or len(password.encode()) > 72:
        sys.exit("Usa al menos 12 caracteres y hasta 72 bytes.")
    if password != getpass.getpass("Repite la contraseña: "):
        sys.exit("Las contraseñas no coinciden.")
    if input("Si validaste el hook root_token_hook en este proyecto escribe ACTIVAR: ") != "ACTIVAR":
        sys.exit("Alta cancelada.")
    try:
        with psycopg.connect(sslmode="verify-full", connect_timeout=10) as db:
            db.execute("select private.install_root(%s,%s,%s)", (uid, email, password))
    except psycopg.Error as exc:
        sys.exit(f"Alta no confirmada. Verifica el proyecto y los requisitos. SQLSTATE {exc.sqlstate}")
    print("Alta confirmada. Comprueba el inicio de sesión con código por correo.")


if __name__ == "__main__":
    main()
