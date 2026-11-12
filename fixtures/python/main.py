import os

from calc import UserService, add

total: int = add(1, 2)
label: str = add(3, 4)  # deliberate type error: int is not assignable to str

service = UserService()
print(total, label, service.get_user(1))
