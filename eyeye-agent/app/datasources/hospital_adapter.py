"""医院数据接入的适配器接口。

真实医院系统（HIS/病历档案）接入方式待与医院确认；这里先定义接口，
MVP 用 MockHospitalAdapter 顶。真实适配器完成后，替换 get_adapter()
的返回值即可，调用方零改动。

检查数值（视力、屈光度、眼轴）只能来自这里或家长上传的原件，
不允许从行为数据推算。
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from datetime import date, timedelta
from typing import Any


class HospitalAdapter(ABC):
    """把医院侧的检查/病历记录拉到本地档案的接口。"""

    name: str

    @abstractmethod
    def fetch_records(self, user_id: int) -> list[dict[str, Any]]:
        """Return records: {record_date, record_type, data} sorted oldest-first."""


class MockHospitalAdapter(HospitalAdapter):
    """演示数据：两次相隔约半年的眼科检查，显示轻微变化。

    数值为虚构演示值，界面上必须标注「医院接口待接入 · 演示数据」。
    """

    name = "hospital_mock"

    def fetch_records(self, user_id: int) -> list[dict[str, Any]]:
        today = date.today()
        earlier = (today - timedelta(days=182)).isoformat()
        recent = (today - timedelta(days=14)).isoformat()
        return [
            {
                "record_date": earlier,
                "record_type": "exam",
                "data": {
                    "va_right": "5.0",
                    "va_left": "5.0",
                    "se_right": "+0.75D",
                    "se_left": "+0.50D",
                    "axial_right": "22.9mm",
                    "axial_left": "23.0mm",
                    "note": "远视储备偏低，建议半年后复查（演示数据）",
                    "hospital": "演示眼科医院",
                },
            },
            {
                "record_date": recent,
                "record_type": "exam",
                "data": {
                    "va_right": "5.0",
                    "va_left": "4.9",
                    "se_right": "+0.50D",
                    "se_left": "+0.25D",
                    "axial_right": "23.1mm",
                    "axial_left": "23.2mm",
                    "note": "远视储备继续下降，属近视高风险，建议加强行为管理并三个月复查（演示数据）",
                    "hospital": "演示眼科医院",
                },
            },
        ]


def get_adapter() -> HospitalAdapter:
    """真实医院适配器就绪前，固定返回 mock。"""
    return MockHospitalAdapter()
